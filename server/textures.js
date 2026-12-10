import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invalid, object } from '../client/operations.js';
import { failure } from '../client/protocol.js';
import { sendJson } from './transport.js';

const directory = fileURLToPath(new URL('../uploads/', import.meta.url));
const maxBytes = 8 * 1024 * 1024;
const maxDimension = 2048;
const idPattern = '^[a-f0-9]{64}$';
const validId = new RegExp(idPattern);
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex');
const nameSchema = { type: 'string', pattern: '^[^\\u0000-\\u001f\\u007f]+$', maxLength: 120 };
const fields = {
  id: { type: 'string', pattern: idPattern }, name: nameSchema, mimeType: { enum: ['image/png', 'image/jpeg'] },
  width: { type: 'integer' }, height: { type: 'integer' },
};
const descriptor = object(fields, Object.keys(fields));
const uploadOperation = {
  name: 'texture.upload',
  description: 'Copy a PNG or JPEG from an absolute Mac file path and register it under a unique texture name.',
  parameters: object({ name: nameSchema, path: { type: 'string', maxLength: 4096 } }, ['name', 'path']),
  response: descriptor,
};
const listOperation = {
  name: 'texture.list',
  description: 'List uploaded textures, including unused textures. Pass an ID as material.textureId in a scene command.',
  parameters: object(),
  response: { type: 'array', items: descriptor },
};

function imageInfo(bytes) {
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.readUInt32BE(8) === 13 && bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.subarray(-12).equals(pngEnd)) {
    return { mimeType: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    return null;
  }
  // JPEG dimensions are in the Start of Frame segment, before the scan data.
  let offset = 2;
  while (offset < bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      return { mimeType: 'image/jpeg', width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}

async function metadata(id) {
  try {
    return JSON.parse(await readFile(join(directory, id, 'texture.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function list() {
  const ids = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const textures = await Promise.all(ids.filter(id => validId.test(id)).map(metadata));
  return textures.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

async function upload({ path, name }, requestId, signal) {
  if (!name.trim() || name !== name.trim()) {
    return failure(requestId, 'INVALID_PARAMETERS', 'Use a non-empty texture name without surrounding whitespace.');
  }
  if (!isAbsolute(path) || path.includes('\0')) {
    return failure(requestId, 'INVALID_PARAMETERS', 'Provide an absolute Mac file path.');
  }
  const id = createHash('sha256').update(name.normalize('NFC').toLowerCase()).digest('hex');
  const conflict = () => failure(requestId, 'TEXTURE_NAME_EXISTS', 'A texture with that name is already registered.');
  if (await metadata(id)) return conflict();

  let bytes;
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) return failure(requestId, 'INVALID_TEXTURE', 'The texture source must be a regular file.');
      if (info.size > maxBytes) return failure(requestId, 'PAYLOAD_TOO_LARGE', 'Texture files are limited to 8 MiB.');
      const chunks = [];
      for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false, signal })) chunks.push(chunk);
      bytes = Buffer.concat(chunks);
    } finally {
      await file.close();
    }
  } catch {
    return failure(requestId, 'TEXTURE_SOURCE_UNAVAILABLE', 'The Mac could not read the texture source file.');
  }
  if (bytes.length > maxBytes) return failure(requestId, 'PAYLOAD_TOO_LARGE', 'Texture files are limited to 8 MiB.');
  const info = imageInfo(bytes);
  if (!info || Math.min(info.width, info.height) < 1 || Math.max(info.width, info.height) > maxDimension) {
    return failure(requestId, 'INVALID_TEXTURE', 'Use a PNG or JPEG no larger than 2048 pixels on either side.');
  }
  const result = { id, name, ...info };
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, '.texture-'));
  try {
    await writeFile(join(staging, 'image'), bytes, { signal });
    await writeFile(join(staging, 'texture.json'), JSON.stringify(result), { signal });
    signal.throwIfAborted();
    await rename(staging, join(directory, id));
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) return conflict();
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return { requestId, success: true, result };
}

export async function executeWithTextures(operation, params, signal, execute) {
  if (operation === uploadOperation.name || operation === listOperation.name) {
    const requestId = randomUUID();
    const schema = operation === uploadOperation.name ? uploadOperation : listOperation;
    const error = invalid(params, schema.parameters);
    if (error) return failure(requestId, 'INVALID_PARAMETERS', error);
    if (operation === uploadOperation.name) return upload(params, requestId, signal);
    return { requestId, success: true, result: await list() };
  }
  const result = await execute(operation, params, signal);
  if (operation === 'api.describe' && result.success && Array.isArray(result.result?.operations)) {
    result.result.operations.push(uploadOperation, listOperation);
  }
  return result;
}

export async function serveTexture(request, response, id) {
  if (![undefined, 'same-origin'].includes(request.headers['sec-fetch-site']) || request.headers.origin) {
    return sendJson(response, 403, failure(null, 'FORBIDDEN', 'Use the same-origin texture URL.'));
  }
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    return sendJson(response, 405, failure(null, 'METHOD_NOT_ALLOWED', 'Use GET to fetch a texture.'));
  }
  const info = validId.test(id) && await metadata(id);
  if (!info) return sendJson(response, 404, failure(null, 'TEXTURE_NOT_FOUND', 'No uploaded texture has that ID.'));
  const bytes = await readFile(join(directory, id, 'image'));
  response.writeHead(200, {
    'Content-Type': info.mimeType, 'Content-Length': bytes.length, 'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
  });
  response.end(bytes);
}
