import { navigationDestination } from './position-schema.js';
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
const flag = { type: 'boolean' };
const region = settings.bounds;
const list = items => ({ type: 'array', items });
const destinationFallback = { enum: ['nearestReachable'] };
const query = { mapId: text, start: point, destination: point, snapDistance: distance, destinationFallback, smoothPath: flag };
const diagnostics = required({
  bounds: region, layers: list(required({ position: point, region: count, reachable: flag })),
  crossings: list(required({ from: point, to: point, allowed: flag })), blocked: list(point),
});
const route = object({
  mapId: text, generation: count, start: point, destination: point, found: flag,
  resolvedStart: point, resolvedDestination: point, fallbackDestination: point, waypoints: list(point), length: distance,
  reason: { enum: ['outsideBounds', 'noSupport', 'insufficientClearance', 'noRoute'] },
  diagnostics,
}, ['mapId', 'generation', 'start', 'destination', 'found']);
export const debugResult = object({
  enabled: flag, mapId: text, generation: count, layerCount: count, rejectedCount: count,
  route,
}, ['enabled']);
export const navigationOperations = {
  find: {
    name: 'navigation.findPath', description: 'Query a saved fresh map without a viewer. Optionally include connectivity inside diagnostics bounds.',
    parameters: object({ ...query, diagnostics: region }, ['mapId', 'start', 'destination']), response: route,
  },
  debug: {
    name: 'navigation.debug', description: 'Show a temporary viewer overlay for a map region and optional route. Disable with enabled:false.',
    parameters: { oneOf: [required({ enabled: { enum: [false] } }),
      object({ enabled: { enum: [true] }, mapId: text, bounds: region }, ['enabled', 'mapId']),
      object({ enabled: { enum: [true] }, ...query, bounds: region }, ['enabled', 'mapId', 'start', 'destination'])] },
    response: debugResult,
  },
  bake: {
    name: 'navigation.bake', description: 'Bake static navigation in world meters, or replace mapId using complete settings. Standalone only.',
    parameters: object({ ...settings, mapId: text }, Object.keys(settings)), response: navigationSummary,
  },
  get: { name: 'navigation.getMap', description: 'Read saved navigation settings and freshness.', parameters: byId, response: navigationSummary },
  list: { name: 'navigation.listMaps', description: 'List saved navigation map summaries.', parameters: object(),
    response: { type: 'array', items: navigationSummary } },
  delete: { name: 'navigation.deleteMap', description: 'Delete an unreferenced navigation map.', parameters: byId, response: byId },
};

export const navigationBinding = object({
  name: text, groupId: text, mapId: text, destination: navigationDestination, speed: positive,
  pivotOffset: point, faceRoute: flag, autoStart: flag, snapDistance: distance, destinationFallback, smoothPath: flag, arrivalRadius: distance,
}, ['groupId', 'mapId', 'destination', 'speed', 'arrivalRadius']);
export const navigationEvent = { enum: ['arrived', 'blocked', 'unreachable'] };
export const navigationMatch = object({
  requestId: count, event: navigationEvent, position: point, reason: text, blockerId: text,
}, ['requestId', 'event', 'position']);
export const navigationInspect = {
  name: 'navigation.inspect', description: 'Inspect viewer-local navigation progress and failures. Request includeWaypoints for the current route.',
  parameters: object({ id: text, includeWaypoints: flag }, ['id']),
  response: object({
    source: { enum: ['runtime'] }, id: text, groupId: text, mapId: text, generation: count, requestId: count,
    status: { enum: ['idle', 'planning', 'moving', 'arrived', 'unreachable', 'blocked'] },
    destination: navigationDestination, sampledDestination: point, resolvedStart: point, resolvedDestination: point, fallbackDestination: point,
    foot: point, pivot: point, traveled: distance, remaining: distance, waypoints: list(point),
    reason: text, resetReason: text, blockerId: text, lastTerminal: navigationMatch,
  }, ['source', 'id', 'groupId', 'mapId', 'generation', 'requestId', 'status', 'destination', 'foot', 'pivot', 'traveled', 'remaining']),
};
