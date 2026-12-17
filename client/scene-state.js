import { randomExpression } from './random-expression.js';
import { object, OperationError } from './operations.js';

export const stateKey = { type: 'string', minLength: 1, maxLength: 128 };
export const stateValue = { oneOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] };
export const stateOwner = { ...object({ ref: { enum: ['entity'] }, id: stateKey }, ['ref', 'id']),
  description: 'Saved group ID. Omit for scene-wide state. Up to 256 declarations per store and 1024 total.' };
const hitOwner = { ...object({ ref: { enum: ['hitOwner'] } }, ['ref']),
  description: 'Group of the sampled hit. Requires a typed ownerState criterion.' };
export const actionOwner = { oneOf: [stateOwner, hitOwner] };
const hitProperty = { ...object({ ref: { enum: ['hitProperty'] }, key: stateKey }, ['ref', 'key']),
  description: 'Scalar from the sampled hit. Requires the key and type in cast.match.properties.' };
export const scalarMap = items => ({ type: 'object', maxProperties: 32, propertyNames: stateKey, additionalProperties: items });
export const ownerFields = owner => owner ? { owner } : {};
export const stateId = (key, owner) => JSON.stringify([owner?.id, key]);
export const stateScope = object({ owner: stateOwner });
export const byKey = object({ owner: stateOwner, key: stateKey }, ['key']);
const entry = object({ owner: stateOwner, key: stateKey, initial: stateValue }, ['key', 'initial']);
const saved = object({
  owner: stateOwner, id: stateKey, generation: stateKey, definition: object({ initial: stateValue }, ['initial']),
}, ['id', 'generation', 'definition']);
export const maxStoreKeys = 256;
const list = (items, maxItems = maxStoreKeys) => ({ type: 'array', items, maxItems });
const liveEntry = object({ owner: stateOwner, key: stateKey, value: stateValue }, ['key', 'value']);
const source = { enum: ['runtime'] };
const operation = (name, description, parameters, response) => ({ name: `state.${name}`, description, parameters, response });
export const stateDefinitions = {
  list: list(saved, 1024),
  operations: {
    create: operation('create', 'Declare a scene or group state key with a saved initial value.', entry, entry),
    update: operation('update', 'Change a saved initial value while preserving its type and the current live value.', entry, entry),
    get: operation('get', 'Read a saved state definition by key.', byKey, entry),
    list: operation('list', 'List saved definitions for one store in declaration order.', stateScope, list(entry)),
    delete: operation('delete', 'Remove an unreferenced saved state key.', byKey, byKey),
  },
};
export const stateLiveOperations = {
  inspectState: operation('inspect', 'Read a live state value from the viewer.',
    byKey, object({ source, ...liveEntry.properties }, ['source', 'key', 'value'])),
  inspectAllState: operation('inspectAll', 'Read live values for one store from the viewer.',
    stateScope, object({ source, entries: list(liveEntry) }, ['source', 'entries'])),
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
  object({ owner: actionOwner, state: stateKey }, ['state']),
  hitProperty,
] };
const numericOperandSchema = { oneOf: [...operandSchema.oneOf, deltaTimeOperand, randomExpression()] };
const action = (name, fields = {}) =>
  object({ owner: actionOwner, type: { enum: [`state.${name}`] }, ...fields }, ['type', ...Object.keys(fields)]);
export const stateActions = [
  ...Object.keys(binary).map(name => action(name, { key: stateKey,
    operand: [null, 'number'].includes(binary[name][0]) ? numericOperandSchema : operandSchema })),
  action('reset', { key: stateKey }), action('resetAll'), action('toggle', { key: stateKey }),
  action('clamp', { key: stateKey, min: numericOperandSchema, max: numericOperandSchema }),
];
export const isStateAction = type => type.startsWith('state.');

export function stateActionRefs({ key, owner, operand, min, max }) {
  const refs = key === undefined ? [] : [{ key, ...ownerFields(owner) }];
  for (const value of [operand, min, max]) {
    if (value?.state !== undefined) refs.push({ key: value.state, ...ownerFields(value.owner) });
  }
  return refs;
}

const unknownKey = key => new OperationError('OBJECT_NOT_FOUND', `Unknown state key ${JSON.stringify(key)}.`);

export function initialStateValue(definitions, key, owner) {
  const row = definitions.get(stateId(key, owner));
  if (!row) throw unknownKey(key);
  return row.definition.initial;
}

export function validateStateThreshold(source, definitions) {
  if (source.type === 'stateThreshold' && typeof initialStateValue(definitions, source.key, source.owner) !== 'number') {
    throw new OperationError('INVALID_PARAMETERS', 'A state threshold requires a numeric state key.');
  }
}

function invalidAction(action, reason) {
  throw new OperationError('INVALID_PARAMETERS', `${action.type} for ${JSON.stringify(action.key)}: ${reason}`);
}

function resolveOperand(action, operand, type, read, validating, deltaTime, property) {
  if (operand.ref === 'deltaTime') {
    if (type !== 'number') invalidAction(action, 'deltaTime requires a numeric target.');
    if (!validating && deltaTime === undefined) invalidAction(action, 'deltaTime requires an update or timer expiration.');
    return deltaTime;
  }
  if (validating && (operand.ref === 'normalizedContact' || operand.ref === 'random')) {
    if (type !== 'number') invalidAction(action, operand.ref === 'random' ? 'random expressions require a numeric target.' : 'contact mappings require a numeric target.');
    return undefined;
  }
  const result = readOperand(operand, read, deltaTime, property);
  if (typeof result !== type) invalidAction(action, `the operand must be a ${type}.`);
  return validating && (operand.state !== undefined || operand.ref === 'hitProperty') ? undefined : result;
}

function evaluate(action, value, read, validating = false, deltaTime, property) {
  const name = action.type.slice('state.'.length);
  const type = binary[name]?.[0] ?? (name === 'clamp' ? 'number' : name === 'toggle' ? 'boolean' : typeof value);
  if (typeof value !== type) invalidAction(action, `the target must be a ${type}.`);
  if (name === 'clamp') {
    const min = resolveOperand(action, action.min, type, read, validating, deltaTime, property);
    const max = resolveOperand(action, action.max, type, read, validating, deltaTime, property);
    if (min > max) invalidAction(action, 'the clamp minimum exceeds its maximum.');
    return validating ? value : Math.min(Math.max(value, min), max);
  }
  if (name === 'toggle') return !value;
  const other = resolveOperand(action, action.operand, type, read, validating, deltaTime, property);
  if ((name === 'divide' || name === 'modulo') && other === 0) invalidAction(action, 'the divisor must be nonzero.');
  return validating ? value : binary[name][1](value, other);
}

export function readOperand(operand, read, deltaTime, property) {
  if (operand.ref === 'deltaTime') return deltaTime;
  if (operand.ref === 'hitProperty') return property(operand.key);
  return operand.state === undefined ? operand.literal : read(operand.state, operand.owner);
}

export function validateStateAction(action, { read, property }) {
  if (action.type === 'state.resetAll') return;
  const value = read(action.key, action.owner);
  if (action.type !== 'state.reset') evaluate(action, value, read, true, undefined, property);
}

export function createSceneStateStore() {
  let definitions = new Map();
  let values = new Map();
  function sync(rows = [], reset = false) {
    const nextDefinitions = new Map();
    const nextValues = new Map();
    for (const row of rows) {
      const id = stateId(row.id, row.owner);
      const { generation, definition: { initial } } = row;
      const preserve = !reset && definitions.has(id) && definitions.get(id).generation === generation;
      nextDefinitions.set(id, row);
      nextValues.set(id, preserve ? values.get(id) : initial);
    }
    definitions = nextDefinitions;
    values = nextValues;
  }
  function read(key, owner) {
    const id = stateId(key, owner);
    if (!values.has(id)) throw unknownKey(key);
    return values.get(id);
  }
  function execute(action, deltaTime, { read: readCurrent, property }) {
    if (action.type === 'state.resetAll') {
      for (const [id, row] of definitions) {
        if (row.owner?.id === action.owner?.id) values.set(id, row.definition.initial);
      }
      return;
    }
    const value = action.type === 'state.reset' ? initialStateValue(definitions, action.key, action.owner)
      : evaluate(action, read(action.key, action.owner), readCurrent, false, deltaTime, property);
    if (typeof value === 'number' && !Number.isFinite(value)) invalidAction(action, 'the result must be finite.');
    values.set(stateId(action.key, action.owner), value);
  }
  return {
    sync, execute, read,
    type: (key, owner) => typeof values.get(stateId(key, owner)),
    generation: ({ type, key, owner }) => type === 'stateThreshold' ? definitions.get(stateId(key, owner))?.generation : undefined,
    inspect: ({ key, owner }) => ({ source: 'runtime', key, ...ownerFields(owner), value: read(key, owner) }),
    inspectAll: ({ owner } = {}) => ({ source: 'runtime', entries: [...definitions]
      .filter(([, row]) => row.owner?.id === owner?.id)
      .map(([id, row]) => ({ key: row.id, ...ownerFields(owner), value: values.get(id) })) }),
  };
}
