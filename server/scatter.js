import { Euler, Quaternion } from 'three';
import { OperationError } from '../client/operations.js';

export const scatterGenerator = 'scatter.v1';
const fixed = value => [[value, value], [value, value], [value, value]];

export function scatterCount({ area: [width, depth], density, rotationRanges, scaleRanges, uniformScale }) {
  const ranges = [...(rotationRanges ?? []), ...(scaleRanges ?? []), ...(uniformScale ? [uniformScale] : [])];
  if ((scaleRanges && uniformScale) || ranges.some(([minimum, maximum]) => minimum > maximum)) {
    throw new OperationError('INVALID_PARAMETERS', 'Use either scaleRanges or uniformScale, and give every range in [min,max] order.');
  }
  return Math.round(width * depth * density);
}

export function generateScatter(recipe, count) {
  const { area: [width, depth], rotationRanges = fixed(0), scaleRanges = fixed(1), uniformScale } = recipe;
  let state = recipe.seed;
  // Mulberry32. Preserve the draw order and math for saved scatter.v1 recipes.
  function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  const sample = ([min, max]) => min + random() * (max - min);
  const radians = range => sample(range) * (Math.PI / 180);
  const euler = new Euler();
  const quaternion = new Quaternion();
  const ranges = uniformScale ? [uniformScale, uniformScale, uniformScale] : scaleRanges;
  const rows = new Map();
  for (let id = 1; id <= count; id++) {
    const position = [(random() - 0.5) * width, 0, (random() - 0.5) * depth].map(Math.fround);
    euler.set(...rotationRanges.map(radians), 'XYZ');
    const rotation = quaternion.setFromEuler(euler).toArray().map(Math.fround);
    const scale = ranges.map(sample);
    if (uniformScale) scale.fill(scale[0]);
    rows.set(id, { position, rotation, scale: scale.map(Math.fround) });
  }
  return { recipe, rows };
}
