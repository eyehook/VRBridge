import { object } from './operations.js';

const number = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const integer = maximum => ({ type: 'integer', minimum: 0, maximum });
const choice = (...values) => ({ enum: values });
const boolean = { type: 'boolean' };
const rgb = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const unit = number(0, 1);
const vector = { type: 'array', minItems: 3, maxItems: 3, items: number(-1000, 1000) };
const range = value => ({ oneOf: [value, object({ min: value, max: value }, ['min', 'max'])] });
export const maxParticleCapacity = 50000;
export const maxSceneParticleCapacity = 200000;
export const maxLifetimeKeys = 8;
const track = value => ({ type: 'array', maxItems: maxLifetimeKeys,
  items: object({ time: unit, value }, ['time', 'value']) });
const dimension = number(0.001, 1000);
const shape = (type, fields = {}) => object({ type: choice(type), ...fields }, ['type', ...Object.keys(fields)]);

const fields = {
  enabled: boolean, simulationSpace: choice('local', 'world'),
  capacity: { ...integer(maxParticleCapacity), minimum: 1 }, emissionRate: number(0, maxParticleCapacity),
  lifetime: range(number(0.01, 120)), speed: range(number(0, 1000)),
  size: range(number(0.0001, 10)), color: range(rgb), opacity: range(unit),
  seed: integer(0xffffffff), prewarm: boolean, velocityInheritance: unit,
  spawnShape: { oneOf: [shape('point'), shape('rectangle', { width: dimension, depth: dimension }),
    shape('disk', { radius: dimension }), shape('box', { width: dimension, height: dimension, depth: dimension })] },
  direction: vector, spread: number(0, 180),
  gravity: vector, wind: vector, drag: number(0, 30),
  turbulence: object({ amplitude: number(0, 100), frequency: number(0, 30) }, ['amplitude', 'frequency']),
  appearance: choice('hard', 'soft'), blending: choice('normal', 'additive'),
  depthTest: boolean, depthWrite: boolean,
  sizeTrack: track(number(0, 100)), colorTrack: track(rgb), opacityTrack: track(unit),
};

export const particleDefaults = {
  enabled: true, simulationSpace: 'local', capacity: 1024, emissionRate: 100,
  lifetime: 2, speed: 1, size: 0.04, color: '#ffffff', opacity: 1,
  seed: 1, prewarm: false, velocityInheritance: 0, spawnShape: { type: 'point' },
  direction: [0, 1, 0], spread: 15, gravity: [0, 0, 0], wind: [0, 0, 0], drag: 0,
  turbulence: { amplitude: 0, frequency: 1 }, appearance: 'hard', blending: 'normal',
  depthTest: true, depthWrite: false, sizeTrack: [], colorTrack: [], opacityTrack: [],
};
const properties = Object.fromEntries(Object.entries(fields).map(([key, schema]) =>
  [key, { ...schema, default: particleDefaults[key] }]));

export const particlePatch = object(properties);
export const particleDefinition = object(properties, Object.keys(properties));

export function particleIssue(config) {
  if (Math.hypot(...config.direction) < 1e-8) return 'Particle direction must be nonzero.';
  for (const key of ['lifetime', 'speed', 'size', 'opacity']) {
    if (config[key].min > config[key].max) return `Particle ${key} min must be at most max.`;
  }
  for (const key of ['sizeTrack', 'colorTrack', 'opacityTrack']) {
    if (config[key].some(({ time }, i, keys) => i && time <= keys[i - 1].time)) {
      return `Particle ${key} times must increase strictly.`;
    }
  }
  return null;
}

export const burstCount = { ...integer(256), minimum: 1 };
export const burstResult = object({
  position: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } },
  direction: vector,
  requested: burstCount, spawned: integer(256), skipped: integer(256),
}, ['position', 'requested', 'spawned', 'skipped']);

export function burstIssue(config, count) {
  if (!Number.isInteger(count) || count < 1 || count > burstCount.maximum) return 'Burst count must be an integer from 1 to 256.';
  if (config.simulationSpace !== 'world') return 'Particle bursts require a world-space emitter.';
  if (count > config.capacity) return 'Burst count exceeds emitter capacity.';
  return null;
}

export const particleStatsOperation = {
  name: 'particles.stats',
  description: 'Read compact particle statistics from the connected viewer. Submitted slots include expired particles until recycled.',
  parameters: object({ id: { type: 'string', maxLength: 64 } }, ['id']),
  response: object({
    id: { type: 'string' }, enabled: boolean, paused: boolean, simulationSpace: fields.simulationSpace,
    capacity: fields.capacity, emissionRate: fields.emissionRate, submittedSlots: integer(maxParticleCapacity),
    skippedBirths: integer(Number.MAX_SAFE_INTEGER), attributeBytes: integer(Number.MAX_SAFE_INTEGER),
    lastBurst: burstResult,
    pointSizeRange: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
  }, ['id', 'enabled', 'paused', 'simulationSpace', 'capacity', 'emissionRate', 'submittedSlots', 'skippedBirths', 'attributeBytes']),
};

export const particleControls = Object.fromEntries([
  ['play', 'Continue particle simulation from its current age.'],
  ['resume', 'Continue particle simulation from its current age.'],
  ['pause', 'Freeze particle ages and births without changing enablement or scene animation.'],
  ['reset', 'Clear the population and restart its clock without changing enablement or pause state.'],
].map(([action, description]) => [action, {
  name: `particles.${action}`, description, parameters: particleStatsOperation.parameters,
  response: object({ id: { type: 'string' }, paused: boolean }, ['id', 'paused']),
}]));
