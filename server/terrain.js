import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { maxTerrainSamples, terrainIdSchema, terrainOperations } from '../client/terrain-schema.js';
import { invalid, OperationError } from '../client/operations.js';
import { failure } from '../client/protocol.js';
import { checkAssetFile, terrainDirectory as directory } from './scene-paths.js';
import { sendJson } from './transport.js';

const validId = new RegExp(terrainIdSchema.pattern);
const decompress = promisify(gunzip);
const maxBytes = 48 * 1024 * 1024;

export async function terrainMetadata(id) {
  try {
    return JSON.parse(await readFile(join(directory, id, 'manifest.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function checkTerrainAsset(id) {
  const asset = await terrainMetadata(id);
  if (invalid(asset, terrainOperations.list.response.items) || asset.id !== id ||
      asset.manifest.columns * asset.manifest.rows > maxTerrainSamples) {
    throw new Error('Missing or invalid terrain metadata.');
  }
  await checkAssetFile(join(directory, id, 'height.u16.gz'));
  return asset;
}

export async function readTerrainGrid({ id, manifest }, verify = false) {
  const size = manifest.columns * manifest.rows * 2;
  if (!validId.test(id) || !Number.isSafeInteger(size) || size <= 0 || size > maxTerrainSamples * 2) {
    throw new OperationError('INVALID_PARAMETERS', 'The saved terrain manifest is invalid.');
  }
  try {
    const compressed = await readFile(join(directory, id, 'height.u16.gz'));
    if (verify) {
      const canonical = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
      if (createHash('sha256').update(JSON.stringify(canonical)).update(compressed).digest('hex') !== id) {
        throw new Error('Terrain checksum mismatch.');
      }
    }
    const grid = await decompress(compressed, { maxOutputLength: size });
    if (grid.length === size) return grid;
  } catch (error) {
    if (error.code === 'ENOENT') throw new OperationError('OBJECT_NOT_FOUND', 'The saved terrain file is missing.');
  }
  throw new OperationError('EXECUTION_FAILED', 'The saved terrain grid could not be decoded.');
}

export async function listTerrain() {
  const entries = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return (await Promise.all(entries.filter(id => validId.test(id)).sort().map(terrainMetadata))).filter(Boolean);
}

export async function uploadTerrain({ path, manifest }, signal) {
  const { columns, rows } = manifest;
  if (columns * rows > maxTerrainSamples || !isAbsolute(path) || path.includes('\0')) {
    throw new OperationError('INVALID_PARAMETERS', 'Use an absolute Mac path and at most 22 million elevation samples.');
  }
  let bytes;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid source size.');
      const chunks = [];
      for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false, signal })) chunks.push(chunk);
      bytes = Buffer.concat(chunks);
    } finally {
      await file.close();
    }
  } catch {
    signal?.throwIfAborted();
    throw new OperationError('INVALID_PARAMETERS', 'Provide a readable gzip file up to 48 MiB.');
  }
  const size = columns * rows * 2;
  try {
    if (bytes.length > maxBytes || (await decompress(bytes, { maxOutputLength: size })).length !== size) {
      throw new Error('Invalid elevation grid size.');
    }
  } catch {
    throw new OperationError('INVALID_PARAMETERS', 'The gzip data must contain exactly rows × columns little-endian uint16 samples.');
  }
  signal?.throwIfAborted();
  const canonical = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  const id = createHash('sha256').update(JSON.stringify(canonical)).update(bytes).digest('hex');
  const descriptor = { id, manifest: canonical };
  if (await terrainMetadata(id)) return descriptor;
  await mkdir(directory, { recursive: true });
  const stage = await mkdtemp(join(directory, '.terrain-'));
  try {
    await writeFile(join(stage, 'height.u16.gz'), bytes, { signal });
    await writeFile(join(stage, 'manifest.json'), JSON.stringify(descriptor), { signal });
    signal?.throwIfAborted();
    await rename(stage, join(directory, id));
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
  return descriptor;
}

export async function serveTerrain(request, response, id) {
  if (request.headers.origin || ![undefined, 'same-origin'].includes(request.headers['sec-fetch-site'])) {
    return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the same-origin terrain URL.'));
  }
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Use GET to fetch terrain.'));
  }
  const file = validId.test(id) && join(directory, id, 'height.u16.gz');
  const info = file && await stat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info) return sendJson(response, 404, failure(null, 'OBJECT_NOT_FOUND', 'Unknown terrain asset.'));
  response.writeHead(200, {
    'Content-Type': 'application/gzip', 'Content-Length': info.size, 'Cache-Control': 'private, max-age=31536000, immutable',
    'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
  });
  await pipeline(createReadStream(file), response).catch(error => {
    if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  });
}
