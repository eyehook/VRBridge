import { object, OperationError } from '../client/operations.js';

const alias = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const operation = { type: 'string', minLength: 1, maxLength: 96 };
const index = { type: 'integer', minimum: 0 };
const error = object({ code: { type: 'string' }, message: { type: 'string' } }, ['code', 'message']);

export const validateBatchOperation = {
  name: 'scene.validateBatch',
  description: 'Dry-run ordered scene authoring operations against a copy of the current scene. Use as on creates and {"$ref":"alias"} in later parameters. Refer to API.md for supported operations.',
  parameters: object({
    operations: { type: 'array', minItems: 1, maxItems: 256, items:
      object({ operation, params: { type: 'object' }, as: alias }, ['operation']) },
  }, ['operations']),
  response: object({
    valid: { type: 'boolean' },
    results: { type: 'array', items: { oneOf: [
      object({ index, operation, success: { enum: [true] } }, ['index', 'operation', 'success']),
      object({ index, operation, success: { enum: [false] }, error }, ['index', 'operation', 'success', 'error']),
    ] } },
  }, ['valid', 'results']),
};

export const applyBatchOperation = {
  name: 'scene.applyBatch',
  description: 'Commit ordered authoring edits atomically. References name earlier creates. Failure discards all edits.',
  parameters: validateBatchOperation.parameters,
  response: object({ aliases: { type: 'object' }, revision: { type: 'string' } }, ['aliases', 'revision']),
};

const idCreators = new Set([
  'scene.clone', 'assembly.create', 'assembly.capture', 'assembly.instantiate', 'clip.create', 'clip.bind', 'material.create', 'scene.create', 'group.create', 'instances.create',
  'path.create', 'animation.create', 'animation.clip', 'volume.create', 'trigger.create', 'physics.create', 'pressable.create', 'control.create',
  'motion.create', 'timer.create', 'navigation.create',
]);
const authoringOperations = new Set([
  ...idCreators, 'spawn.setLimits', 'clip.delete', 'assembly.delete', 'assembly.replace', 'navigation.replace', 'navigation.delete',
  'material.update', 'material.delete', 'scene.update', 'scene.delete', 'scene.clear', 'scene.setLocomotion',
  'environment.update', 'environment.reset',
  'group.ungroup', 'parent.set',
  'instances.add', 'instances.update', 'instances.remove', 'instances.replace',
  'path.delete', 'animation.deleteClip', 'animation.setClipRoute', 'animation.follow', 'animation.update', 'animation.delete',
  'volume.replace', 'volume.delete', 'trigger.replace', 'trigger.delete', 'physics.replace', 'physics.delete', 'physics.setSettings', 'pressable.replace', 'pressable.delete', 'control.replace', 'control.delete',
  'motion.replace', 'motion.delete', 'timer.replace', 'timer.delete', 'state.create', 'state.update', 'state.delete',
]);

function resolveAliases(value, aliases, depth = 0) {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 32) throw new OperationError('INVALID_PARAMETERS', 'Batch parameters are nested too deeply.');
  if (Array.isArray(value)) return value.map(item => resolveAliases(item, aliases, depth + 1));
  if (Object.hasOwn(value, '$ref')) {
    if (Object.keys(value).length !== 1 || typeof value.$ref !== 'string') {
      throw new OperationError('INVALID_PARAMETERS', 'An alias reference must contain only a string $ref.');
    }
    if (!aliases.has(value.$ref)) {
      throw new OperationError('UNRESOLVED_ALIAS', 'The reference must name an earlier successful create in this batch.');
    }
    return aliases.get(value.$ref);
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveAliases(item, aliases, depth + 1)]));
}

export async function validateBatch(operations, execute, signal, aliases = new Map()) {
  const results = [];
  for (const [index, { operation, params = {}, as }] of operations.entries()) {
    signal?.throwIfAborted();
    const entry = { index, operation };
    try {
      if (operation === 'scene.delete' && (params.preview !== undefined || params.revision !== undefined)) {
        throw new OperationError('UNSUPPORTED_BATCH_OPERATION', 'Preview and revision checks require a standalone deletion.');
      }
      if (!authoringOperations.has(operation)) {
        throw new OperationError('UNSUPPORTED_BATCH_OPERATION', 'This operation is unavailable in a scene authoring dry run.');
      }
      if (as !== undefined && (!idCreators.has(operation) || aliases.has(as))) {
        throw new OperationError('INVALID_PARAMETERS', 'Use a unique alias on a create operation that returns an ID.');
      }
      const reply = await execute(operation, resolveAliases(params, aliases), signal);
      signal?.throwIfAborted();
      if (reply.success && as !== undefined) aliases.set(as, reply.result.id);
      results.push(reply.success ? { ...entry, success: true } : { ...entry, success: false, error: reply.error });
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      results.push({ ...entry, success: false, error: { code: error.code, message: error.message } });
    }
  }
  return { valid: results.every(result => result.success), results };
}
