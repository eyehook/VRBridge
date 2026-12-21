import { createHash } from 'node:crypto';
import { open, readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Quaternion, Vector3 } from 'three';
import { object, OperationError } from '../client/operations.js';
import { decodeShadow, matchesProjection, maxShadowBytes, sizes } from '../client/shadow-format.js';
import { createTransformEvaluator } from '../client/animation.js';
import { packInstances } from '../client/instance-format.js';
import { sceneDirectory } from './scene-paths.js';
import { storeAsset, withAssetWriter } from './asset-write.js';
import { worldMatrix } from './hierarchy.js';

const directory = join(sceneDirectory, 'shadows');
const recipes = join(directory, 'bakes');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const id = { type: 'string', pattern: '^object-[0-9]+$' };
const flag = { type: 'boolean' };
const selection = {
  casterIds: { type: 'array', items: id, minItems: 1, maxItems: 1024 },
  includeTerrain: flag,
};
const resolution = { enum: sizes };
const maxDistance = { type: 'number', minimum: 0.1, maximum: 1000 };
const vector = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const fields = { shadowId: hash, resolution, maxDistance, center: vector, direction: vector };
const descriptor = object(fields, Object.keys(fields));
const operation = (name, description, parameters, response = descriptor) => ({
  name: 'shadow.' + name,
  description,
  parameters,
  response,
});
const upload = operation(
  'upload',
  'Register a VRSM binary from an absolute local path.',
  object({ path: { type: 'string', maxLength: 4096 } }, ['path']),
);
const get = operation(
  'get',
  'Validate a stored VRSM map and return projection metadata.',
  object({ shadowId: hash }, ['shadowId']),
);
const list = operation('list', 'List registered depth maps without pixel data.', object(), {
  type: 'array',
  items: descriptor,
});
const bake = operation(
  'bake',
  'Bake visible authored casters for a directional light. Omit casterIds for all. Assignment defaults to false.',
  object({ lightId: id, resolution, maxDistance, ...selection, assign: flag }, [
    'lightId',
    'resolution',
    'maxDistance',
  ]),
  object(
    { ...fields, bakeId: hash, assigned: flag, bakeMs: { type: 'number' }, casterCount: { type: 'integer' } },
    [...Object.keys(fields), 'bakeId', 'assigned', 'casterCount', 'bakeMs'],
  ),
);
const inspect = operation(
  'inspect',
  'Check an assigned or proposed map against the saved scene. Request details for caster IDs.',
  object({ lightId: id, shadowId: hash, bakeId: hash, details: flag }, ['lightId']),
  object(
    {
      shadowId: hash,
      bakeId: hash,
      availability: { enum: ['ready', 'unavailable'] },
      compatibility: { enum: ['compatible', 'incompatible', 'unknown'] },
      freshness: { enum: ['current', 'stale', 'unknown'] },
      reason: { type: 'string' },
      casterCount: { type: 'integer' },
      ...selection,
      dependencies: { type: 'array', items: id },
    },
    ['shadowId', 'availability', 'compatibility', 'freshness'],
  ),
);
const fail = message => {
  throw new OperationError('INVALID_PARAMETERS', message);
};

async function readBinary(path) {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxShadowBytes)
      fail('Supply a regular VRSM file up to ' + maxShadowBytes + ' bytes.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) fail('Incomplete VRSM file.');
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await file.close();
  }
}
function describe(bytes) {
  try {
    return { shadowId: digest(bytes), ...decodeShadow(bytes) };
  } catch (error) {
    fail(error.message);
  }
}
export async function readShadow(shadowId) {
  if (!/^[a-f0-9]{64}$/.test(shadowId)) fail('Invalid shadow ID.');
  const bytes = await readBinary(join(directory, shadowId, 'depth.bin')).catch(() =>
    fail('Unavailable shadow ' + shadowId),
  );
  const metadata = describe(bytes);
  if (metadata.shadowId !== shadowId) fail('Shadow hash mismatch.');
  return { bytes, metadata };
}
async function store(bytes, signal) {
  const metadata = describe(bytes);
  await withAssetWriter(() => storeAsset(directory, metadata.shadowId, { 'depth.bin': bytes }, signal));
  return (await readShadow(metadata.shadowId)).metadata;
}
async function recipe({ shadowId, bakeId }) {
  if (!bakeId) return;
  if (!/^[a-f0-9]{64}$/.test(bakeId)) fail('Invalid bake ID.');
  const bytes = await readFile(join(recipes, bakeId, 'inputs.json')).catch(() =>
    fail('Missing bake record.'),
  );
  if (digest(bytes) !== bakeId) fail('Damaged bake record.');
  const record = JSON.parse(bytes);
  if (record.shadowId !== shadowId) fail('Bake record belongs to another map.');
  return record;
}
const matrix = (o, state) => worldMatrix(o, state.objects, createTransformEvaluator(), () => [], 0);
function pose(state, lightId) {
  const o = state.objects.get(lightId);
  if (o?.light?.kind !== 'directional') fail('Select a directional light by ID.');
  const m = matrix(o, state);
  return {
    center: new Vector3().setFromMatrixPosition(m).toArray(),
    direction: new Vector3(...o.light.direction)
      .applyQuaternion(new Quaternion().setFromRotationMatrix(m.clone().extractRotation(m)))
      .normalize()
      .toArray(),
  };
}
export async function validateShadowAssets(objects, previous) {
  const assets = new Map();
  let pixels = 0;
  for (const o of objects.values()) {
    const s = o.light?.shadow;
    if (s?.mode !== 'baked') continue;
    if (!assets.has(s.shadowId)) {
      const { metadata } = await readShadow(s.shadowId);
      assets.set(s.shadowId, metadata);
      pixels += metadata.resolution ** 2;
      if (pixels > 8388608) fail('Reduce distinct baked maps to 8388608 total pixels.');
    }
    await recipe(s);
    if (previous.get(o.id)?.light?.shadow?.shadowId !== s.shadowId) {
      const { center, direction } = pose({ objects }, o.id);
      if (!matchesProjection(assets.get(s.shadowId), center, direction))
        fail('Align light center and direction with the shadow projection.');
    }
  }
}

function inputs(state, { casterIds, includeTerrain = false }) {
  const selected = casterIds && new Set(casterIds);
  if (selected && (selected.size !== casterIds.length || casterIds.some(id => !state.objects.has(id))))
    fail('Select distinct existing caster or group IDs.');
  if (
    casterIds?.some(id => {
      const o = state.objects.get(id);
      return o.type !== 'group' && !o.castShadow;
    })
  )
    fail('Explicit selections require casting geometry or groups.');
  const casters = [];
  for (const o of state.objects.values()) {
    if (!o.castShadow) continue;
    let visible = true,
      included = !selected;
    for (let p = o; p; p = p.parent?.kind === 'group' ? state.objects.get(p.parent.id) : null) {
      visible &&= p.visible;
      included ||= selected.has(p.id);
    }
    if (!included || !visible) continue;
    const rows = state.collections.get(o.id)?.rows;
    if (o.instanceCount !== undefined && (!rows || state.collections.get(o.id).unavailable))
      fail('Restore missing instance data before baking.');
    casters.push({
      id: o.id,
      type: o.type,
      geometry: o.geometry,
      meshId: o.meshId,
      matrix: matrix(o, state).toArray(),
      rows,
      doubleSided: o.material.doubleSided ?? ['plane', 'circle', 'ring', 'teapot'].includes(o.type),
    });
  }
  if (includeTerrain && !state.terrainAsset) fail('Select available terrain before baking.');
  const terrain = includeTerrain ? state.terrain : null;
  const signature = casters.map(({ rows, ...o }) => ({
    ...o,
    placements: rows && digest(packInstances(rows)),
  }));
  const fingerprint = digest(JSON.stringify({ version: 1, signature, terrain }));
  return { casters, terrain, terrainAsset: includeTerrain ? state.terrainAsset : null, fingerprint };
}

async function runWorker(shadowJob, signal) {
  const worker = new Worker(new URL('./shadow-bake.js', import.meta.url), { workerData: { shadowJob } });
  const stop = () => worker.terminate();
  signal?.addEventListener('abort', stop);
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', e => reject(new OperationError('BAKE_FAILED', e.message)));
      worker.once('exit', () => reject(new OperationError('BAKE_FAILED', 'Shadow bake interrupted.')));
    });
  } finally {
    signal?.removeEventListener('abort', stop);
    await worker.terminate();
  }
}

export function registerShadows(operations, registry, mutate, current, update) {
  operations.push(upload, get, list, bake, inspect);
  registry.registerDefinition(upload, async ({ path }, signal) => {
    if (!isAbsolute(path)) fail('Supply an absolute VRSM path.');
    const bytes = await readBinary(path).catch(() => fail('Cannot read VRSM file. Check path and size.'));
    return store(bytes, signal);
  });
  registry.registerDefinition(get, async ({ shadowId }) => (await readShadow(shadowId)).metadata);
  registry.registerDefinition(list, async () => {
    const names = await readdir(directory).catch(e => {
      if (e.code === 'ENOENT') return [];
      throw e;
    });
    const results = [];
    for (const name of names.sort())
      if (/^[a-f0-9]{64}$/.test(name)) results.push((await readShadow(name)).metadata);
    return results;
  });
  // Serialize the snapshot and assignment with other scene edits. The viewer runs independently.
  mutate(bake, async ({ lightId, resolution, maxDistance, assign = false, ...selection }, signal) => {
    const start = performance.now();
    const state = current();
    const projection = { ...pose(state, lightId), resolution, maxDistance };
    const job = inputs(state, selection);
    if (!job.casters.length && !job.terrain) fail('Select at least one visible casting object or terrain.');
    const bytes = await runWorker({ ...job, projection }, signal);
    const metadata = await store(bytes, signal);
    const { shadowId } = metadata;
    const record = JSON.stringify({
      shadowId,
      selection,
      fingerprint: job.fingerprint,
      dependencies: job.casters.map(o => o.id),
    });
    const bakeId = digest(record);
    await withAssetWriter(() => storeAsset(recipes, bakeId, { 'inputs.json': record }, signal));
    if (assign) await update({ id: lightId, light: { shadow: { mode: 'baked', shadowId, bakeId } } }, signal);
    return {
      ...metadata,
      bakeId,
      assigned: assign,
      casterCount: job.casters.length,
      bakeMs: performance.now() - start,
    };
  });
  registry.registerDefinition(inspect, async ({ lightId, shadowId, bakeId, details }) => {
    const state = current();
    if (bakeId && !shadowId) fail('Supply shadowId with bakeId.');
    const s = shadowId ? { shadowId, bakeId } : state.objects.get(lightId)?.light?.shadow;
    if (!s?.shadowId) fail('Specify a map or select a light with a baked shadow.');
    const result = {
      shadowId: s.shadowId,
      availability: 'unavailable',
      compatibility: 'unknown',
      freshness: 'unknown',
    };
    try {
      const { metadata } = await readShadow(s.shadowId);
      result.availability = 'ready';
      const { center, direction } = pose(state, lightId);
      result.compatibility = matchesProjection(metadata, center, direction) ? 'compatible' : 'incompatible';
      const record = await recipe(s);
      if (record) {
        result.bakeId = s.bakeId;
        result.casterCount = record.dependencies.length;
        if (details) Object.assign(result, record.selection, { dependencies: record.dependencies });
        result.freshness = 'stale';
        if (inputs(state, record.selection).fingerprint === record.fingerprint) result.freshness = 'current';
      }
    } catch (error) {
      result.reason = error.message;
    }
    return result;
  });
}
