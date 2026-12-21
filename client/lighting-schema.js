import { object } from './operations.js';

export const maxLights = 8;
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const intensity = { type: 'number', minimum: 0, maximum: 1000 };
const direction = {
  type: 'array', minItems: 3, maxItems: 3,
  items: { type: 'number', minimum: -1000000, maximum: 1000000 },
};

export const defaultShadows = { enabled: false, floorReceives: true, terrainReceives: true };
const flag = { type: 'boolean' };
export const shadowSettings = object({ enabled: flag, floorReceives: flag, terrainReceives: flag }, Object.keys(defaultShadows));
const filter = { enum: ['linear', 'nearest'] };
const softness = { type: 'number', minimum: 0, maximum: 3 };
const shadow = { oneOf: [{ type: 'null' }, object({
  mode: { enum: ['dynamic'] }, quality: { enum: ['low', 'medium', 'high'] },
  maxDistance: { type: 'number', minimum: 0.1, maximum: 1000 },
  filter, softness,
  updateHz: { type: 'number', minimum: 1, maximum: 120 },
}, ['quality', 'maxDistance', 'updateHz'])] };

const asset = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const baked = object({
  mode: { enum: ['baked'] }, shadowId: asset, bakeId: asset,
  filter, softness,
  bias: { type: 'number', minimum: -0.01, maximum: 0.01 },
  normalBias: { type: 'number', minimum: 0, maximum: 0.1 },
}, ['mode', 'shadowId']);
const fields = {
  hemisphere: { skyColor: color, groundColor: color, intensity },
  directional: { shadow: { oneOf: [...shadow.oneOf, baked] }, color, direction, intensity },
  point: { shadow, color, intensity, range: { type: 'number', exclusiveMinimum: 0, maximum: 1000 } },
};

export const lightDefinition = {
  oneOf: Object.entries(fields).map(([kind, properties]) =>
    object({ kind: { enum: [kind] }, ...properties }, ['kind', ...Object.keys(properties).filter(key => key !== 'shadow')])),
};

export function lightPatch(kind) {
  return object(fields[kind]);
}

export const lightNeedsDirection = light =>
  light.kind === 'directional' && Math.hypot(...light.direction) === 0;
