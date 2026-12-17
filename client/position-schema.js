import { scalarMap } from './scene-state.js';
import { object } from './operations.js';
import { parentReferences } from './parenting.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const vector = items => ({ type: 'array', minItems: 3, maxItems: 3, items });
export const worldPosition = vector({ type: 'number', minimum: -1e6, maximum: 1e6 });
const entity = { ref: { enum: ['entity'] }, id };
export const anchor = { oneOf: [
  object(entity, ['ref', 'id']),
  object({ ref: { enum: parentReferences } }, ['ref']),
] };
const entityPosition = offset => object({ ...entity, offset }, ['ref', 'id']);
export const relativePosition = offset => ({ oneOf: [
  entityPosition(offset),
  object({ ref: { enum: [...parentReferences, 'markedPosition'] }, offset }, ['ref']),
] });
export const navigationDestination = { oneOf: [worldPosition, entityPosition(worldPosition)] };

const planeFields = {
  plane: object({ point: worldPosition, normal: vector({ type: 'number' }) }, ['point', 'normal']),
  maxDistance: { type: 'number', exclusiveMinimum: 0 },
};
const plane = { type: { enum: ['rayPlane'] }, ...planeFields };
export const intersection = object(plane, Object.keys(plane));
const rayPlane = object({ ...plane,
  ray: object({
    source: { enum: ['leftController', 'rightController'] },
    pose: { enum: ['targetRay', 'grip'] },
  }, ['source']),
}, [...Object.keys(plane), 'ray']);

// Segment endpoints cannot themselves cast, keeping query cost bounded.
const base = [...relativePosition(worldPosition).oneOf, rayPlane];
const endpoint = { oneOf: [worldPosition, ...base] };
export const segment = { set: id, from: endpoint, to: endpoint };
const scalarType = { enum: ['number', 'boolean', 'string'] };
const match = object({ ownerState: scalarMap(scalarType), properties: scalarMap(scalarType) });
export const castFilter = { oneOf: [
  object({ ...segment, volume: id }, ['from', 'to', 'set', 'volume']),
  object({ ...segment, match }, ['from', 'to', 'set', 'match']),
] };
const cast = object({ type: { enum: ['cast'] }, ...segment }, ['type', 'set', 'from', 'to']);
export const positionExpression = (literal = worldPosition) => ({ oneOf: [literal, ...base, cast] });
