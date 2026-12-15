import { constants } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { object, OperationError } from '../client/operations.js';
import { storeMesh } from './meshes.js';
import { storeTexture } from './textures.js';
import { withAssetWriter } from './asset-write.js';
import { meshDirectory, textureDirectory } from './scene-paths.js';

const maxBytes = 32 * 1024 * 1024;
const id = { type: 'string', maxLength: 64 };
const text = { type: 'string', minLength: 1, maxLength: 120 };
export const glbImportOperation = {
  name: 'scene.importGlb',
  description: 'Convert a self-contained GLB from an absolute Mac path into native scene geometry, materials and reusable clips.',
  parameters: object({
    path: { type: 'string', minLength: 1, maxLength: 4096 }, label: text,
    clip: { oneOf: [{ type: 'integer', minimum: 0, maximum: 31 }, { type: 'null' }] },
  }, ['path']),
  response: object({
    id, nodes: { type: 'object' }, clipId: id,
    clips: { type: 'array', items: object({ id, name: text, keys: { type: 'array', items: text } }, ['id', 'name', 'keys']) },
    warnings: { type: 'array', items: text },
  }, ['id', 'nodes', 'clips', 'warnings']),
};

async function readSource(path, signal) {
  if (!isAbsolute(path) || path.includes('\0')) throw new OperationError('INVALID_PARAMETERS', 'Provide an absolute Mac file path.');
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile()) throw new OperationError('INVALID_GLB', 'The source must be a regular GLB file.');
      if (info.size > maxBytes) throw new OperationError('PAYLOAD_TOO_LARGE', 'GLB imports are limited to 32 MiB.');
      const chunks = [];
      for await (const chunk of file.createReadStream({ end: maxBytes, autoClose: false, signal })) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (bytes.length > maxBytes) throw new OperationError('PAYLOAD_TOO_LARGE', 'GLB imports are limited to 32 MiB.');
      return bytes;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof OperationError || signal?.aborted) throw error;
    throw new OperationError('GLB_SOURCE_UNAVAILABLE', 'The Mac could not read the GLB source file.');
  }
}

async function convert(bytes, signal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./glb-import-worker.js', import.meta.url), { workerData: bytes });
  const listener = new AbortController();
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('GLB import worker exited (' + code + ').')));
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true, signal: listener.signal });
    });
    if (result.error) throw new OperationError('INVALID_GLB', result.error);
    return result;
  } finally {
    listener.abort();
    await worker.terminate();
  }
}

async function checkExisting(path, bytes, signal) {
  const stored = await readFile(path, { signal }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stored?.equals(Buffer.from(bytes))) {
    throw new OperationError('INVALID_GLB', 'An existing native asset is missing or its bytes conflict with the import.');
  }
}

async function installAssets(plan, signal, save) {
  return withAssetWriter(async () => {
    const created = [];
    try {
      for (const { bytes, metadata } of plan.meshes) {
        const path = await storeMesh(bytes, metadata, signal);
        if (path) created.push(path);
        else await checkExisting(join(meshDirectory, metadata.meshId, 'mesh.bin'), bytes, signal);
      }
      for (const { bytes, metadata } of plan.textures) {
        const path = await storeTexture(bytes, metadata, signal);
        if (path) created.push(path);
        else await checkExisting(join(textureDirectory, metadata.id, 'image'), bytes, signal);
      }
      return await save();
    } catch (error) {
      await Promise.all(created.map(path => rm(path, { recursive: true, force: true })));
      throw error;
    }
  });
}

export async function importGlb(params, signal, transaction) {
  const plan = await convert(await readSource(params.path, signal), signal);
  const label = params.label ?? (basename(params.path).replace(/\.glb$/i, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) || 'Imported GLB');
  const clipIndex = params.clip === undefined ? (plan.clips.length ? 0 : null) : params.clip;
  if (clipIndex !== null && !plan.clips[clipIndex]) {
    throw new OperationError('INVALID_PARAMETERS', 'The GLB has no animation at that zero-based clip index.');
  }
  const operations = [{ operation: 'group.create', as: 'root', params: { label } }];
  for (const { key, parent, group, name, ...fields } of plan.nodes) {
    const hierarchy = { kind: 'group', id: { $ref: parent } };
    const caption = (label.slice(0, 60) + ' / ' + key + ' ' + name).slice(0, 120).trimEnd();
    operations.push({ operation: group ? 'group.create' : 'scene.create', as: key,
      params: { ...fields, parent: hierarchy, ...(group ? { label: caption } : { name, type: 'mesh' }) } });
  }
  const clips = plan.clips.map((clip, index) => {
    const name = label.slice(0, 55) + ' / ' + (index + 1) + ' ' + clip.name.slice(0, 55);
    const key = 'clipAsset' + index;
    operations.push({ operation: 'clip.create', as: key, params: { name, clip } });
    const keys = [...new Set(clip.channels.map(channel => channel.targetId))];
    return { key, name: clip.name, keys };
  });
  if (clipIndex !== null) {
    const clip = clips[clipIndex];
    operations.push({ operation: 'clip.bind', as: 'playingClip', params: {
      id: { $ref: clip.key }, group: { $ref: 'root' }, name: clip.name,
      bindings: clip.keys.map(key => ({ key, targetId: { $ref: key } })),
    } });
  }
  const meshMetadata = new Map(plan.meshes.map(({ metadata }) => [metadata.meshId, metadata]));
  const textureMetadata = new Map(plan.textures.map(({ metadata }) => [metadata.id, metadata]));
  const { aliases } = await transaction(operations, signal, true, {
    meshMetadata, textureMetadata, save: persist => installAssets(plan, signal, persist),
  });
  return {
    id: aliases.root, nodes: Object.fromEntries(plan.nodes.map(({ key }) => [key, aliases[key]])),
    clips: clips.map(({ key, ...clip }) => ({ id: aliases[key], ...clip })),
    ...(aliases.playingClip ? { clipId: aliases.playingClip } : {}), warnings: plan.warnings,
  };
}
