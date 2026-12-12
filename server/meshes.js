import { Box3, Vector3 } from 'three';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { meshIdSchema } from '../client/api-schema.js';
import { decodeMesh, maxMeshBytes, MeshFormatError } from '../client/mesh-format.js';
import { meshDirectory as directory } from './scene-paths.js';
import { object } from '../client/operations.js';
import { failure } from '../client/protocol.js';
import { readBody, sendJson } from './transport.js';

const validId = new RegExp(meshIdSchema.pattern);
const contentType = 'application/octet-stream';
const fields = {
  meshId: meshIdSchema,
  vertexCount: { type: 'integer' },
  triangleCount: { type: 'integer' },
  hasNormals: { type: 'boolean' },
  hasUvs: { type: 'boolean' },
  hasColors: { type: 'boolean' },
};
export const meshListOperation = {
  name: 'mesh.list',
  description: 'List raw meshes registered with POST /mesh/uploads. Download original VRBM bytes with GET /mesh/uploads/<meshId>.',
  parameters: object(),
  response: { type: 'array', items: object(fields, Object.keys(fields)) },
};

async function readStored(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function readMeshMetadata(id) {
  const bytes = await readStored(join(directory, id, 'mesh.json'));
  return bytes && { hasColors: false, ...JSON.parse(bytes) };
}

export async function readMeshBounds(id) {
  const bytes = await readStored(join(directory, id, 'mesh.bin'));
  if (!bytes) return null;
  const { positions, indices } = decodeMesh(bytes);
  const point = new Vector3();
  const bounds = new Box3();
  for (const index of indices) bounds.expandByPoint(point.fromArray(positions, 3 * index));
  return bounds;
}

export async function listMeshes() {
  const names = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const entries = await Promise.all(names.filter(id => validId.test(id)).sort()
    .map(readMeshMetadata));
  return { requestId: randomUUID(), success: true, result: entries.filter(Boolean) };
}

async function upload(request, response) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== contentType) {
    return sendJson(response, 415, failure(null, 'UNSUPPORTED_CONTENT_TYPE', `Use ${contentType}.`));
  }
  const bytes = await readBody(request, response, maxMeshBytes);
  if (!bytes || response.destroyed) return;
  let mesh;
  try {
    mesh = decodeMesh(bytes);
  } catch (error) {
    if (!(error instanceof MeshFormatError)) throw error;
    return sendJson(response, 400, failure(null, 'INVALID_MESH', error.message));
  }

  const meshId = createHash('sha256').update(bytes).digest('hex');
  const result = {
    meshId, vertexCount: mesh.vertexCount, triangleCount: mesh.triangleCount,
    hasNormals: Boolean(mesh.normals), hasUvs: Boolean(mesh.uvs), hasColors: Boolean(mesh.colors),
  };
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, '.mesh-'));
  try {
    await writeFile(join(staging, 'mesh.bin'), bytes);
    await writeFile(join(staging, 'mesh.json'), JSON.stringify(result));
    await rename(staging, join(directory, meshId));
  } catch (error) {
    // Identical mesh bytes always return the same ID, including concurrent uploads.
    if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  if (!response.destroyed) sendJson(response, 200, { requestId: randomUUID(), success: true, result });
}

export async function handleMesh(request, response, meshId) {
  if (request.headers.origin || (meshId === undefined
    ? request.headers['sec-fetch-site'] !== undefined
    : ![undefined, 'same-origin'].includes(request.headers['sec-fetch-site']))) {
    return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the local upload API or same-origin download URL.'));
  }
  const method = meshId === undefined ? 'POST' : 'GET';
  if (request.method !== method) {
    response.setHeader('Allow', method);
    return sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Method not allowed.'));
  }
  if (meshId === undefined) return upload(request, response);

  const bytes = validId.test(meshId) && await readStored(join(directory, meshId, 'mesh.bin'));
  if (!bytes) return sendJson(response, 404, failure(null, 'MESH_NOT_FOUND', 'No uploaded mesh has that ID.'));
  response.writeHead(200, {
    'Content-Type': contentType, 'Content-Length': bytes.length, 'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
  });
  response.end(bytes);
}
