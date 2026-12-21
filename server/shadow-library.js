import { createHash } from 'node:crypto';
import { readdir, readFile, rm, stat, rename, mkdtemp, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { object, OperationError } from '../client/operations.js';
import { withAssetWriter } from './asset-write.js';

const id = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const ids = { type: 'array', items: id };
const flag = { type: 'boolean' };
const asset = object(
  {
    shadowId: id,
    bytes: { type: 'integer' },
    lights: { type: 'array', items: { type: 'string' } },
    bakeIds: ids,
  },
  ['shadowId', 'bytes', 'lights', 'bakeIds'],
);
const usage = {
  name: 'shadow.usage',
  description: 'Inspect saved users, depth bytes and bake records by map.',
  parameters: object({ shadowId: id }),
  response: { type: 'array', items: asset },
};
const report = object(
  {
    reason: { type: 'string' },
    preview: flag,
    revision: id,
    candidates: ids,
    protected: ids,
    deleted: ids,
    failed: ids,
    remaining: ids,
  },
  ['preview', 'revision', 'candidates', 'protected', 'deleted', 'failed', 'remaining'],
);
const remove = {
  name: 'shadow.delete',
  description:
    'Preview removal of an unused shadow and its bake records. Commit with preview:false and the returned revision.',
  parameters: object({ shadowId: id, preview: flag, revision: id }, ['shadowId']),
  response: report,
};
const prune = {
  ...remove,
  name: 'shadow.prune',
  description:
    'Preview unused maps. Commit the same selection with preview:false and the returned revision. Check failed and remaining.',
  parameters: object({ preview: flag, revision: id }),
};

async function names(path) {
  try {
    return (await readdir(path)).filter(name => /^[a-f0-9]{64}$/.test(name)).sort();
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

// Stage a complete map and its provenance before removing files. Only retire
// known asset directories. Never recursively delete extra user files.
async function retire(directory, recipes, row) {
  const sources = [
    ...row.bakeIds.map(id => [join(recipes, id), 'inputs.json']),
    [join(directory, row.shadowId), 'depth.bin'],
  ];
  for (const [source, filename] of sources) {
    const files = await readdir(source, { withFileTypes: true });
    if (files.length !== 1 || files[0].name !== filename || !files[0].isFile())
      throw Error('Unexpected contents.');
  }
  const staging = await mkdtemp(join(directory, '.retire-'));
  const moved = [];
  try {
    for (const [source, filename] of sources) {
      const destination = join(staging, String(moved.length));
      await rename(source, destination);
      moved.push({ source, destination, filename });
    }
  } catch (error) {
    for (const { source, destination } of moved.reverse()) await rename(destination, source);
    await rmdir(staging);
    throw error;
  }
  for (const { destination, filename } of moved) {
    await rm(join(destination, filename));
    await rmdir(destination);
  }
  await rmdir(staging);
}

export function registerLibrary(operations, mutate, current, directory, recipes) {
  async function catalog(shadowId) {
    const maps = new Map();
    for (const key of await names(directory)) {
      if (shadowId && key !== shadowId) continue;
      const { size } = await stat(join(directory, key, 'depth.bin'));
      maps.set(key, { shadowId: key, bytes: size, lights: [], bakeIds: [] });
    }
    if (shadowId && !maps.size) throw new OperationError('OBJECT_NOT_FOUND', 'Unknown shadow asset.');
    for (const key of await names(recipes)) {
      const bytes = await readFile(join(recipes, key, 'inputs.json'));
      if (createHash('sha256').update(bytes).digest('hex') !== key)
        throw new OperationError('INVALID_PARAMETERS', 'Damaged bake record ' + key);
      maps.get(JSON.parse(bytes).shadowId)?.bakeIds.push(key);
    }
    for (const o of current().objects.values()) maps.get(o.light?.shadow?.shadowId)?.lights.push(o.id);
    return [...maps.values()];
  }
  operations.push(usage, remove, prune);
  mutate(usage, ({ shadowId }) => catalog(shadowId));
  for (const operation of [remove, prune])
    mutate(operation, ({ shadowId, preview = true, revision }, signal) =>
      withAssetWriter(async () => {
        const rows = await catalog(shadowId);
        const key = createHash('sha256')
          .update(JSON.stringify([operation.name, rows]))
          .digest('hex');
        const candidates = rows.filter(row => !row.lights.length);
        const result = {
          preview,
          revision: key,
          candidates: candidates.map(row => row.shadowId),
          protected: rows.filter(row => row.lights.length).map(row => row.shadowId),
          deleted: [],
          failed: [],
          remaining: [],
        };
        if (preview) return result;
        if (revision !== key)
          throw new OperationError('INVALID_PARAMETERS', 'Preview this selection again before deleting.');
        if (shadowId && result.protected.length)
          throw new OperationError('INVALID_PARAMETERS', 'Detach all lights using this map first.');
        for (const row of candidates) {
          signal?.throwIfAborted();
          try {
            await retire(directory, recipes, row);
            result.deleted.push(row.shadowId);
          } catch (error) {
            result.reason =
              'Check permissions and contents for ' +
              row.shadowId +
              ' (' +
              (error.code ?? 'unexpected contents') +
              ').';
            result.failed.push(row.shadowId);
            result.remaining = result.candidates.slice(result.deleted.length + 1);
            break;
          }
        }
        return result;
      }),
    );
}
