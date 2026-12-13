import { object } from './operations.js';

export const maxLights = 8;
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const intensity = { type: 'number', minimum: 0, maximum: 1000 };
const direction = {
  type: 'array', minItems: 3, maxItems: 3,
  items: { type: 'number', minimum: -1000000, maximum: 1000000 },
};

const fields = {
  hemisphere: { skyColor: color, groundColor: color, intensity },
  directional: { color, direction, intensity },
  point: { color, intensity, range: { type: 'number', exclusiveMinimum: 0, maximum: 1000 } },
};

export const lightDefinition = {
  oneOf: Object.entries(fields).map(([kind, properties]) =>
    object({ kind: { enum: [kind] }, ...properties }, ['kind', ...Object.keys(properties)])),
};

export function lightPatch(kind) {
  return object(fields[kind]);
}

export const lightNeedsDirection = light =>
  light.kind === 'directional' && Math.hypot(...light.direction) === 0;
