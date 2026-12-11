import { failure, operationName, record } from './protocol.js';

export class OperationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const object = (properties = {}, required = []) =>
  ({ type: 'object', properties, required, additionalProperties: false });

export const describeOperation = {
  name: 'api.describe',
  description: 'Discover the operations and JSON Schemas supported by VRBridge.',
  parameters: object(),
  response: object({ operations: { type: 'array', items: object({
    name: { type: 'string' }, description: { type: 'string' },
    parameters: { type: 'object' }, response: { type: 'object' },
  }, ['name', 'description', 'parameters', 'response']) } }, ['operations']),
};

export function invalid(value, schema, path = 'params') {
  if (schema.oneOf) {
    return schema.oneOf.filter(option => !invalid(value, option, path)).length === 1
      ? null : `${path} does not match any allowed form.`;
  }
  if (schema.enum && !schema.enum.includes(value)) return `${path} has an unsupported value.`;
  switch (schema.type) {
    case 'object':
      if (!record(value)) return `${path} must be an object.`;
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key)) return `${path}.${key} is required.`;
      }
      for (const [key, entry] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) {
          if (schema.additionalProperties === false) return `${path}.${key} is unsupported.`;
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
      if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value)) ||
          value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity) ||
          value <= (schema.exclusiveMinimum ?? -Infinity)) return `${path} must be a finite number in the allowed range.`;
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
    () => ({ operations: [...operations.values()].map(({ metadata }) => metadata) }));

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
