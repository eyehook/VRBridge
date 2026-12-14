import { randomExpression } from './random-expression.js';
import { object, OperationError } from './operations.js';

export const stateKey = { type: 'string', minLength: 1, maxLength: 128 };
export const stateValue = { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] };
const byKey = object({ key: stateKey }, ['key']);
const entry = object({ key: stateKey, initial: stateValue }, ['key', 'initial']);
const saved = object({
  id: stateKey, generation: stateKey, definition: object({ initial: stateValue }, ['initial']),
}, ['id', 'generation', 'definition']);
const list = items => ({ type: 'array', items, maxItems: 256 });
const liveEntry = object({ key: stateKey, value: stateValue }, ['key', 'value']);
const source = { enum: ['runtime'] };
const operation = (name, description, parameters, response) => ({ name: `state.${name}`, description, parameters, response });
export const stateDefinitions = {
  list: list(saved),
  operations: {
    create: operation('create', 'Declare a scene state key with a saved initial value.', entry, entry),
    update: operation('update', 'Change a saved initial value while preserving its type and the current live value.', entry, entry),
    get: operation('get', 'Read a saved state definition by key.', byKey, entry),
    list: operation('list', 'List saved state definitions in declaration order.', object(), list(entry)),
    delete: operation('delete', 'Remove an unreferenced saved state key.', byKey, byKey),
  },
};
export const stateLiveOperations = {
  inspectState: operation('inspect', 'Read a live state value from the viewer.',
    byKey, object({ source, ...liveEntry.properties }, ['source', 'key', 'value'])),
  inspectAllState: operation('inspectAll', 'Read all live state values from the viewer.',
    object(), object({ source, entries: list(liveEntry) }, ['source', 'entries'])),
};

const binary = {
  set: [null, (_, operand) => operand],
  add: ['number', (value, operand) => value + operand],
  subtract: ['number', (value, operand) => value - operand],
  multiply: ['number', (value, operand) => value * operand],
  divide: ['number', (value, operand) => value / operand],
  modulo: ['number', (value, operand) => value % operand],
  min: ['number', Math.min],
  max: ['number', Math.max],
  and: ['boolean', (value, operand) => value && operand],
  or: ['boolean', (value, operand) => value || operand],
  append: ['string', (value, operand) => value + operand],
};
export const deltaTimeOperand = { ...object({ ref: { enum: ['deltaTime'] } }, ['ref']),
  description: 'Seconds for the current update or timer expiration. Only valid in those triggers.' };
export const operandSchema = { oneOf: [
  object({ literal: stateValue }, ['literal']),
  object({ state: stateKey }, ['state']),
] };
const numericOperandSchema = { oneOf: [...operandSchema.oneOf, deltaTimeOperand, randomExpression()] };
const action = (name, fields = {}) =>
  object({ type: { enum: [`state.${name}`] }, ...fields }, ['type', ...Object.keys(fields)]);
export const stateActions = [
  ...Object.keys(binary).map(name => action(name, { key: stateKey,
    operand: [null, 'number'].includes(binary[name][0]) ? numericOperandSchema : operandSchema })),
  action('reset', { key: stateKey }), action('resetAll'), action('toggle', { key: stateKey }),
  action('clamp', { key: stateKey, min: numericOperandSchema, max: numericOperandSchema }),
];
export const isStateAction = type => type.startsWith('state.');

export function stateActionKeys({ key, operand, min, max }) {
  return [key, operand?.state, min?.state, max?.state].filter(key => key !== undefined);
}

const unknownKey = key => new OperationError('OBJECT_NOT_FOUND', `Unknown state key ${JSON.stringify(key)}.`);

export function initialStateValue(definitions, key) {
  const row = definitions.get(key);
  if (!row) throw unknownKey(key);
  return row.definition.initial;
}

export function validateStateThreshold(source, definitions) {
  if (source.type === 'stateThreshold' && typeof initialStateValue(definitions, source.key) !== 'number') {
    throw new OperationError('INVALID_PARAMETERS', 'A state threshold requires a numeric state key.');
  }
}

function invalidAction(action, reason) {
  throw new OperationError('INVALID_PARAMETERS', `${action.type} for ${JSON.stringify(action.key)}: ${reason}`);
}

function resolveOperand(action, operand, type, read, validating, deltaTime) {
  if (operand.ref === 'deltaTime') {
    if (type !== 'number') invalidAction(action, 'deltaTime requires a numeric target.');
    if (!validating && deltaTime === undefined) invalidAction(action, 'deltaTime requires an update or timer expiration.');
    return deltaTime;
  }
  if (validating && (operand.ref === 'normalizedContact' || operand.ref === 'random')) {
    if (type !== 'number') invalidAction(action, operand.ref === 'random' ? 'random expressions require a numeric target.' : 'contact mappings require a numeric target.');
    return undefined;
  }
  const result = operand.state === undefined ? operand.literal : read(operand.state);
  if (typeof result !== type) invalidAction(action, `the operand must be a ${type}.`);
  return validating && operand.state !== undefined ? undefined : result;
}

function evaluate(action, value, read, validating = false, deltaTime) {
  const name = action.type.slice('state.'.length);
  const type = binary[name]?.[0] ?? (name === 'clamp' ? 'number' : name === 'toggle' ? 'boolean' : typeof value);
  if (typeof value !== type) invalidAction(action, `the target must be a ${type}.`);
  if (name === 'clamp') {
    const min = resolveOperand(action, action.min, type, read, validating, deltaTime);
    const max = resolveOperand(action, action.max, type, read, validating, deltaTime);
    if (min > max) invalidAction(action, 'the clamp minimum exceeds its maximum.');
    return validating ? value : Math.min(Math.max(value, min), max);
  }
  if (name === 'toggle') return !value;
  const other = resolveOperand(action, action.operand, type, read, validating, deltaTime);
  if ((name === 'divide' || name === 'modulo') && other === 0) invalidAction(action, 'the divisor must be nonzero.');
  return validating ? value : binary[name][1](value, other);
}

export function validateStateAction(action, definitions) {
  if (action.type === 'state.resetAll') return;
  const read = key => initialStateValue(definitions, key);
  const value = read(action.key);
  if (action.type !== 'state.reset') evaluate(action, value, read, true);
}

export function createSceneStateStore() {
  let definitions = new Map();
  let values = new Map();
  function sync(rows = [], reset = false) {
    const nextDefinitions = new Map();
    const nextValues = new Map();
    for (const row of rows) {
      const { id, generation, definition: { initial } } = row;
      const preserve = !reset && definitions.has(id) && definitions.get(id).generation === generation;
      nextDefinitions.set(id, row);
      nextValues.set(id, preserve ? values.get(id) : initial);
    }
    definitions = nextDefinitions;
    values = nextValues;
  }
  function read(key) {
    if (!values.has(key)) throw unknownKey(key);
    return values.get(key);
  }
  function execute(action, deltaTime) {
    if (action.type === 'state.resetAll') {
      for (const [key, { definition }] of definitions) values.set(key, definition.initial);
      return;
    }
    const value = action.type === 'state.reset' ? initialStateValue(definitions, action.key)
      : evaluate(action, read(action.key), read, false, deltaTime);
    if (typeof value === 'number' && !Number.isFinite(value)) invalidAction(action, 'the result must be finite.');
    values.set(action.key, value);
  }
  return {
    sync, execute, read,
    inspect: ({ key }) => ({ source: 'runtime', key, value: read(key) }),
    inspectAll: () => ({ source: 'runtime', entries: [...values].map(([key, value]) => ({ key, value })) }),
  };
}
