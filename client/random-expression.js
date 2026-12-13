import { object, OperationError } from './operations.js';

const seedSchema = { type: 'integer', minimum: 0, maximum: 0xffffffff };
const unitRange = [0, 1];

function below(value) {
  if (value === 0) return -Number.MIN_VALUE;
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  bits.setBigUint64(0, bits.getBigUint64(0) + (value > 0 ? -1n : 1n));
  return bits.getFloat64(0);
}

export function randomExpression(bounds = { type: 'number' }) {
  const required = ['ref'];
  if ((bounds.minimum ?? -Infinity) > 0 || (bounds.maximum ?? Infinity) < 1) required.push('range');
  return {
    ...object({
      ref: { enum: ['random'] },
      range: { type: 'array', minItems: 2, maxItems: 2, items: bounds },
      seed: seedSchema,
    }, required),
    description: 'Sample a uniform number in the viewer. Range is [min, max), defaulting to [0, 1). Seed is an optional uint32.',
  };
}

export const randomNumber = bounds => ({ oneOf: [bounds, randomExpression(bounds)] });

function visit(value, expression, path = '') {
  if (value === null || typeof value !== 'object') return value;
  if (value.ref === 'random') return expression(value, path);
  if (Array.isArray(value)) return value.map((entry, index) => visit(entry, expression, `${path}/${index}`));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, visit(entry, expression, `${path}/${key}`)]));
}

export function validateRandomAction(action) {
  visit(action, ({ range = unitRange }, path) => {
    if (range[0] >= range[1]) {
      throw new OperationError('INVALID_PARAMETERS', `Random range at ${path} must have min < max.`);
    }
  });
}

function createStream({ seed = globalThis.crypto.getRandomValues(new Uint32Array(1))[0], range = unitRange }, path) {
  let state = seed;
  const stats = { path, seed, draws: 0, last: null };
  return {
    stats,
    draw() {
      // Mulberry32. Preserve this sequence for saved expressions.
      state = (state + 0x6d2b79f5) >>> 0;
      let value = Math.imul(state ^ (state >>> 15), state | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      const unit = ((value ^ (value >>> 14)) >>> 0) / 4294967296;
      const [low, high] = range;
      const span = high - low;
      const sample = Number.isFinite(span) ? low + span * unit : low * (1 - unit) + high * unit;
      stats.draws++;
      stats.last = Math.max(low, sample < high ? sample : below(high));
      return stats.last;
    },
  };
}

export function createRandomAction(action, asOperand = false) {
  const streams = [];
  visit(action, (expression, path) => streams.push(createStream(expression, path)));
  if (streams.length === 0) return null;
  return {
    inspect: () => streams.map(({ stats }) => ({ ...stats })),
    resolve() {
      let index = 0;
      return visit(action, () => {
        const value = streams[index++].draw();
        return asOperand ? { literal: value } : value;
      });
    },
  };
}
