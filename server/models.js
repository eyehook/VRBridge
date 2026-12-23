import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { object, OperationError } from '../client/operations.js';
import { storeAsset, withAssetWriter } from './asset-write.js';
import { sceneDirectory } from './scene-paths.js';
import { readSource, convert, editableModel, installEditableModel } from './glb-import.js';

const directory = join(sceneDirectory, 'models');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const id = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const text = { type: 'string' };
const count = { type: 'integer', minimum: 0 };
const names = { type: 'array', items: text };
const fields = { id, meshes: count, bones: count, morphTargets: count, jointNames: names,
  morphMeshes: { type: 'array', items: object({ name: text, morphs: names }, ['name', 'morphs']) },
  clips: { type: 'array', items: object({ name: text, duration: { type: 'number' }, nodes: names }, ['name','duration','nodes']) } };
const summary = object(fields, Object.keys(fields));
export const modelImport = {
  name: 'model.import',
  description: 'Validate a self-contained GLB. Store an intact reusable model or create editable rigid parts.',
  parameters: { oneOf: [
    object({ path: editableModel.parameters.properties.path, mode: { enum: ['intact'] } }, ['path']),
    editableModel.parameters,
  ] },
  response: { oneOf: [summary, editableModel.response] },
};
export const modelOperations = [
  { name: 'model.get', description: 'Inspect model clip names, durations, animated nodes, joints and morph names.',
    parameters: object({ id }, ['id']), response: summary },
  { name: 'model.list', description: 'List stored model IDs.', parameters: object(), response: { type: 'array', items: id } },
];

export async function modelBytes(key) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new OperationError('INVALID_PARAMETERS', 'Invalid model ID.');
  const bytes = await readFile(join(directory, key, 'model.glb')).catch(() => null);
  if (!bytes || digest(bytes) !== key) throw new OperationError('OBJECT_NOT_FOUND', 'Missing or damaged model ' + key);
  return bytes;
}

const summaries = new Map();
export async function modelSummary(key, signal) {
  if (!summaries.has(key)) {
    const bytes = await modelBytes(key);
    summaries.set(key, { id: key, ...await convert(bytes, signal, true) });
  }
  return summaries.get(key);
}

export async function modelOperation(name, params, signal, transaction) {
  if (name === 'model.get') return modelSummary(params.id, signal);
  if (name === 'model.list') {
    const entries = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return entries.filter(key => /^[a-f0-9]{64}$/.test(key)).sort();
  }
  const bytes = await readSource(params.path, signal);
  const intact = params.mode !== 'editable';
  const plan = await convert(bytes, signal, intact);
  if (!intact) return installEditableModel(plan, params, signal, transaction);
  const key = digest(bytes);
  const summary = { id: key, ...plan };
  await withAssetWriter(async () => {
    if (!await storeAsset(directory, key, { 'model.glb': bytes }, signal)) await modelBytes(key);
  });
  summaries.set(key, summary);
  return summary;
}
