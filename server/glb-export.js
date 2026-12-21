import { link, lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { object, OperationError } from '../client/operations.js';
import { modelBytes, modelSummary } from './models.js';
import { groupParentId } from './hierarchy.js';

const directory = fileURLToPath(new URL('../exports', import.meta.url));
const fields = {
  filename: { type: 'string' }, path: { type: 'string' },
  meshCount: { type: 'integer' }, groupCount: { type: 'integer' }, sizeBytes: { type: 'integer' },
  animationCount: { type: 'integer' },
  warnings: { type: 'array', items: { type: 'string' } },
};
export const glbExportOperation = {
  name: 'scene.exportGlb',
  description: 'Export saved geometry and optional baked animations to a GLB file without a connected viewer.',
  parameters: object({
    filename: {
      type: 'string', maxLength: 120,
      pattern: '^[A-Za-z0-9](?:[A-Za-z0-9 _-]*[A-Za-z0-9_-])?(?:\\.[gG][lL][bB])?(?![\\s\\S])',
    },
    animations: { enum: ['none', 'baked', 'in-place'] },
    ids: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
  }, ['filename']),
  response: object(fields, Object.keys(fields).filter(key => key !== 'animationCount')),
};

async function entry(path) {
  return lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

function filenameConflict(filename) {
  return new OperationError('EXPORT_EXISTS', `An export named "${filename}" already exists. Choose another filename.`);
}

async function checkDirectory() {
  if (!(await lstat(directory)).isDirectory()) {
    throw new OperationError('EXPORT_DIRECTORY_UNAVAILABLE', 'The exports path must be a real directory.');
  }
}

function select(objects, ids) {
  if (!ids) return new Set(objects.keys());
  for (const id of ids) {
    if (!objects.has(id)) throw new OperationError('OBJECT_NOT_FOUND', `No managed object has ID ${JSON.stringify(id)}.`);
  }
  const children = new Map();
  for (const entity of objects.values()) {
    const parent = groupParentId(entity);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(entity.id);
  }
  const selected = new Set(ids);
  for (const id of selected) {
    for (const child of children.get(id) ?? []) selected.add(child);
  }
  return selected;
}

async function build(snapshot, signal) {
  signal?.throwIfAborted();
  const worker = new Worker(new URL('./glb-worker.js', import.meta.url), { workerData: snapshot });
  const listener = new AbortController();
  try {
    const result = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error(`GLB worker exited before returning a result (${code}).`)));
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true, signal: listener.signal });
    });
    if (result.error) throw new OperationError(result.error.code, result.error.message);
    if (!result.bytes) {
      const detail = result.warnings.length ? ` ${result.warnings.join(' ')}` : '';
      throw new OperationError('NO_EXPORTABLE_GEOMETRY', `The selection contains no exportable mesh geometry.${detail}`);
    }
    return result;
  } finally {
    listener.abort();
    await worker.terminate();
  }
}

export async function exportGlb({ filename, ids, animations = 'none' },
  { objects, collections, terrain, floor, animations: tracks }, signal) {
  const selected = select(objects, ids);
  filename = filename.replace(/\.glb$/i, '') + '.glb';
  const path = join(directory, filename);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await checkDirectory();
  if (await entry(path)) throw filenameConflict(filename);

  const models = [...selected].map(id => objects.get(id)).filter(node => node.modelId);
  if (models.length && selected.size !== 1) {
    throw new OperationError('INVALID_PARAMETERS', 'Export a model group individually to preserve its original GLB.');
  }
  async function original(id) {
    const summary = await modelSummary(id, signal);
    return { bytes: await modelBytes(id), meshCount: summary.meshes, groupCount: 1, animationCount: summary.clips.length,
      warnings: ['Original model including all clips. Scene placement and playback settings are omitted.'] };
  }
  const { bytes, ...result } = models.length ? await original(models[0].modelId) : await build({
    objects, selected, collections: new Map([...collections].filter(([id]) => selected.has(id))),
    animationMode: animations, tracks: animations === 'none' ? [] : tracks,
    terrain: !ids && Boolean(terrain), floor: !ids && Boolean(floor),
  }, signal);
  signal?.throwIfAborted();
  await checkDirectory();
  const staging = await mkdtemp(join(directory, '.glb-'));
  try {
    const temporary = join(staging, filename);
    await writeFile(temporary, new Uint8Array(bytes), { flag: 'wx', signal });
    signal?.throwIfAborted();
    // A hard link publishes the completed file atomically and fails if the name was taken.
    await link(temporary, path);
  } catch (error) {
    if (error.code === 'EEXIST') throw filenameConflict(filename);
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return { filename, path, ...result, sizeBytes: bytes.byteLength };
}
