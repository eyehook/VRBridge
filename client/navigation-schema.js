import { object } from './operations.js';

const text = { type: 'string', minLength: 1, maxLength: 128 };
const point = { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } };
const positive = { type: 'number', exclusiveMinimum: 0 };
const distance = { type: 'number', minimum: 0 };
const count = { type: 'integer', minimum: 0 };
const required = fields => object(fields, Object.keys(fields));
const settings = {
  name: text, bounds: required({ min: point, max: point }), resolution: positive,
  profile: required({ radius: positive, height: positive, maxSlopeDegrees: distance, maxStep: distance, maxDrop: distance }),
};
export const navigationSummary = required({
  ...settings, mapId: text, generation: { type: 'integer', minimum: 1 }, sourceRevision: text,
  fresh: { type: 'boolean' }, staleReason: { oneOf: [text, { type: 'null' }] },
  columnCount: count, layerCount: count, edgeCount: count, regionCount: count, byteLength: count,
});
const byId = required({ mapId: text });
export const navigationOperations = {
  bake: {
    name: 'navigation.bake', description: 'Bake static navigation in world meters, or replace mapId using complete settings. Standalone only.',
    parameters: object({ ...settings, mapId: text }, Object.keys(settings)), response: navigationSummary,
  },
  get: { name: 'navigation.getMap', description: 'Read saved navigation settings and freshness.', parameters: byId, response: navigationSummary },
  list: { name: 'navigation.listMaps', description: 'List saved navigation map summaries.', parameters: object(),
    response: { type: 'array', items: navigationSummary } },
  delete: { name: 'navigation.deleteMap', description: 'Delete an unreferenced navigation map.', parameters: byId, response: byId },
};
