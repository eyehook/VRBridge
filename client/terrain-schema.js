import { object } from './operations.js';

export const terrainIdSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const coordinate = { type: 'number', minimum: -1e6, maximum: 1e6 };
const coordinates = length => ({ type: 'array', items: coordinate, minItems: length, maxItems: length });
const samples = { type: 'integer', minimum: 2, maximum: 8193 };
const manifestFields = {
  columns: samples, rows: samples,
  spacingMeters: { type: 'number', minimum: 0.1, maximum: 100 },
  elevationOffsetMeters: coordinate,
  elevationScaleMeters: { type: 'number', minimum: 0.0001, maximum: 10 },
};
const manifest = object(manifestFields, Object.keys(manifestFields));
const descriptor = object({ id: terrainIdSchema, manifest }, ['id', 'manifest']);
export const terrainPlacementSchema = object({ terrainId: terrainIdSchema, origin: coordinates(3) }, ['terrainId', 'origin']);
export const terrainSelection = { oneOf: [
  { type: 'null' },
  object({ terrainId: terrainIdSchema, origin: coordinates(3), spawn: coordinates(2) }, ['terrainId', 'origin', 'spawn']),
] };
export const maxTerrainSamples = 22_000_000;
const state = object({ terrain: terrainSelection }, ['terrain']);
const operation = (name, description, parameters, response) => ({ name, description, parameters, response });

export const terrainOperations = {
  upload: operation('terrain.upload', 'Import a gzip-compressed row-major little-endian uint16 elevation grid from a Mac path.',
    object({ path: { type: 'string', maxLength: 4096 }, manifest }, ['path', 'manifest']), descriptor),
  list: operation('terrain.list', 'List uploaded elevation grids and their manifests.', object(), { type: 'array', items: descriptor }),
  get: operation('terrain.get', 'Read the selected terrain. Null means flat floor.', object(), state),
  set: operation('terrain.set', 'Select an uploaded grid with a world-space XYZ origin and world-space XZ spawn, or null for flat floor.', state, state),
  height: operation('terrain.getHeight', 'Sample the saved terrain on the server at world-space X and Z.',
    object({ x: coordinate, z: coordinate }, ['x', 'z']), {
      oneOf: [
        object({ available: { enum: [true] }, y: { type: 'number' } }, ['available', 'y']),
        object({ available: { enum: [false] }, reason: { enum: ['noTerrain', 'outside'] } }, ['available', 'reason']),
      ],
    }),
};

export function terrainBounds({ columns, rows, spacingMeters }, [minX, , minZ]) {
  return { minX, minZ, maxX: minX + (columns - 1) * spacingMeters, maxZ: minZ + (rows - 1) * spacingMeters };
}
