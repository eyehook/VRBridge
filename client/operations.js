import { failure, operationName, record } from './protocol.js';

export const wasEdited = (edited, id) => Array.isArray(edited) ? edited.includes(id) : edited === id;

export class OperationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const object = (properties = {}, required = []) =>
  ({ type: 'object', properties, required, additionalProperties: false });

const text = { type: 'string' };
const metadata = { name: text, description: text, parameters: { type: 'object' }, response: { type: 'object' } };
export const describeOperation = {
  name: 'api.describe',
  description: 'Discover operations. Filter by namespace or exact operation. Summary omits schemas.',
  parameters: object({ namespace: { ...text, minLength: 1 }, operation: { ...text, minLength: 1 },
    detail: { enum: ['summary', 'full'] } }),
  response: object({ operations: { type: 'array', items: object(metadata, ['name', 'description']) } }, ['operations']),
};

export function describe(operations, { namespace, operation, detail }) {
  const matches = operations.filter(({ name }) => (!namespace || name.startsWith(namespace + '.')) &&
    (!operation || operation === name));
  return { operations: detail === 'summary' ? matches.map(({ name, description }) => ({ name, description })) : matches };
}

export function invalid(value, schema, path = 'params') {
  if (schema.oneOf) {
    const errors = schema.oneOf.map(option => invalid(value, option, path));
    const matches = errors.filter(error => !error).length;
    if (matches === 1) return null;
    if (matches > 1) return `${path} matches multiple allowed forms. Supply one unambiguous form.`;
    if (record(value)) {
      for (const key of ['type', 'kind', 'ref', 'op']) {
        if (!Object.hasOwn(value, key) || !schema.oneOf.every(o => o.properties?.[key]?.enum)) continue;
        const candidates = schema.oneOf.flatMap((o, i) => o.properties[key].enum.includes(value[key]) ? [i] : []);
        if (!candidates.length) return `${path}.${key} has an unsupported value.`;
        if (candidates.length === 1) return errors[candidates[0]];
      }
    }
    const specific = errors.filter(error => error.startsWith(path + '.') || error.startsWith(path + '['));
    return specific.length === 1 ? specific[0] : `${path} does not match any allowed form.`;
  }
  if (schema.enum && !schema.enum.includes(value)) return `${path} has an unsupported value.`;
  switch (schema.type) {
    case 'object':
      if (!record(value)) return `${path} must be an object.`;
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key)) return `${path}.${key} is required.`;
      }
      if (Object.keys(value).length > (schema.maxProperties ?? Infinity)) return `${path} has too many properties.`;
      for (const [key, entry] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) {
          if (schema.additionalProperties === false) return `${path}.${key} is unsupported.`;
          if (schema.propertyNames) {
            const error = invalid(key, schema.propertyNames, `${path} property name`);
            if (error) return error;
          }
          if (typeof schema.additionalProperties === 'object') {
            const error = invalid(entry, schema.additionalProperties, `${path}.${key}`);
            if (error) return error;
          }
          continue;
        }
        const error = invalid(entry, schema.properties[key], `${path}.${key}`);
        if (error) return error;
      }
      break;
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) ||
          value.length > (schema.maxItems ?? Infinity)) return `${path} has an invalid array length or type.`;
      for (const [index, entry] of value.entries()) {
        const error = invalid(entry, schema.items ?? {}, `${path}[${index}]`);
        if (error) return error;
      }
      break;
    case 'number':
    case 'integer':
      if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) {
        return `${path} must be a finite ${schema.type}.`;
      }
      if (value < schema.minimum) return `${path} must be at least ${schema.minimum}, received ${value}.`;
      if (value > schema.maximum) return `${path} must be at most ${schema.maximum}, received ${value}.`;
      if (value <= schema.exclusiveMinimum) return `${path} must exceed ${schema.exclusiveMinimum}, received ${value}.`;
      break;
    case 'string':
      if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? Infinity) ||
          (schema.pattern && !new RegExp(schema.pattern).test(value))) return `${path} has an invalid string value.`;
      break;
    case 'boolean':
      if (typeof value !== 'boolean') return `${path} must be a boolean.`;
      break;
    case 'null':
      if (value !== null) return `${path} must be null.`;
      break;
  }
  return null;
}

export function createRegistry() {
  const operations = new Map();

  function register(name, description, parameters, response, handler) {
    registerDefinition({ name, description, parameters, response }, handler);
  }

  function registerDefinition(metadata, handler) {
    const { name } = metadata;
    if (!operationName.test(name) || operations.has(name)) throw new Error(`Invalid or duplicate operation ${name}`);
    operations.set(name, { metadata, handler });
  }

  registerDefinition(describeOperation,
    params => describe([...operations.values()].map(({ metadata }) => metadata), params));

  async function dispatch({ requestId, operation, params, captureId }, signal) {
    try {
      const entry = operations.get(operation);
      if (!entry) throw new OperationError('UNKNOWN_OPERATION', 'This operation is not registered.');
      const error = invalid(params, entry.metadata.parameters);
      if (error) throw new OperationError('INVALID_PARAMETERS', error);
      signal?.throwIfAborted();
      const result = await entry.handler(params, signal, captureId);
      return { requestId, success: true, result };
    } catch (error) {
      if (error instanceof OperationError) {
        return failure(requestId, error.code, error.message);
      }
      if (!signal?.aborted) console.error('Operation failed:', error);
      return failure(requestId, 'EXECUTION_FAILED', 'The application could not complete the operation.');
    }
  }

  return { register, registerDefinition, dispatch };
}
