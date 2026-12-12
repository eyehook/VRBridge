import { Euler, Quaternion } from 'three';
import { OperationError } from '../client/operations.js';

export const scatterGenerator = 'scatter.v1';
const fixed = value => [[value, value], [value, value], [value, value]];

export function scatterCount({ area, radius, density, rotationRanges, scaleRanges, uniformScale }) {
  const ranges = [...(rotationRanges ?? []), ...(scaleRanges ?? []), ...(uniformScale ? [uniformScale] : [])];
  if ((scaleRanges && uniformScale) || ranges.some(([minimum, maximum]) => minimum > maximum)) {
    throw new OperationError('INVALID_PARAMETERS', 'Use either scaleRanges or uniformScale, and give every range in [min,max] order.');
  }
  const squareMeters = area ? area[0] * area[1] : Math.PI * radius ** 2;
  return Math.round(squareMeters * density);
}

function terrainProjection(recipe, field, frame) {
  const [xx, xy, xz, , yx, yy, yz, , zx, zy, zz, , tx, ty, tz] = frame;
  if (!(yy > 0) || Math.hypot(yx, yz) > yy * 1e-10) {
    throw new OperationError('INVALID_PARAMETERS', 'Terrain scatter requires an upright collection transform.');
  }
  const { minX, minZ, maxX, maxZ } = field.bounds;
  const worldX = (x, z) => tx + xx * x + zx * z;
  const worldZ = (x, z) => tz + xz * x + zz * z;
  const tolerance = 1e-7;
  const { area, radius } = recipe;
  // Each world-axis extent is the projection of the rectangle or transformed disk.
  const extent = (a, b) => area
    ? (Math.abs(a) * area[0] + Math.abs(b) * area[1]) / 2
    : radius * Math.hypot(a, b);
  const extentX = extent(xx, zx);
  const extentZ = extent(xz, zz);
  if (tx - extentX < minX - tolerance || tx + extentX > maxX + tolerance ||
      tz - extentZ < minZ - tolerance || tz + extentZ > maxZ + tolerance) {
    throw new OperationError('INVALID_PARAMETERS', 'The entire scatter area must fit inside the terrain bounds.');
  }
  return (x, z) => {
    const wx = Math.max(minX, Math.min(maxX, worldX(x, z)));
    const wz = Math.max(minZ, Math.min(maxZ, worldZ(x, z)));
    return (field.height(wx, wz) - (ty + xy * x + zy * z)) / yy;
  };
}

export function generateScatter(recipe, count, field, terrainFrame) {
  const { area, radius, rotationRanges = fixed(0), scaleRanges = fixed(1), uniformScale } = recipe;
  let state = recipe.seed;
  // Mulberry32. Preserve the draw order and math for saved scatter.v1 recipes.
  function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  const samplePosition = area ? () => [
    (random() - 0.5) * area[0], 0, (random() - 0.5) * area[1],
  ] : () => {
    const distance = radius * Math.sqrt(random());
    const angle = 2 * Math.PI * random();
    return [distance * Math.cos(angle), 0, distance * Math.sin(angle)];
  };
  const sample = ([min, max]) => min + random() * (max - min);
  const radians = range => sample(range) * (Math.PI / 180);
  const euler = new Euler();
  const quaternion = new Quaternion();
  const ranges = uniformScale ? [uniformScale, uniformScale, uniformScale] : scaleRanges;
  const project = field && terrainProjection(recipe, field, terrainFrame);
  const rows = new Map();
  for (let id = 1; id <= count; id++) {
    const position = samplePosition().map(Math.fround);
    if (project) {
      position[1] = Math.fround(project(position[0], position[2]));
      if (!Number.isFinite(position[1])) throw new OperationError('INVALID_PARAMETERS', 'The fitted instance height exceeds the supported range.');
    }
    euler.set(...rotationRanges.map(radians), 'XYZ');
    const rotation = quaternion.setFromEuler(euler).toArray().map(Math.fround);
    const scale = ranges.map(sample);
    if (uniformScale) scale.fill(scale[0]);
    rows.set(id, { position, rotation, scale: scale.map(Math.fround) });
  }
  return { recipe, rows, terrainFrame };
}
