import { object } from './operations.js';
import { worldPosition as point, anchor } from './position-schema.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const flag = { type: 'boolean' },
  count = { type: 'integer', minimum: 0 };
const positive = { type: 'number', minimum: 0.001, maximum: 1000 };
const time = { type: 'number', minimum: 0 };
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, maxItems, minItems });
const all = fields => object(fields, Object.keys(fields));
const op = (name, description, parameters, response) => ({
  name: 'navigation.' + name,
  description,
  parameters,
  response,
});
const kinds = { enum: ['jump', 'drop', 'ladder', 'portal'] };
const profile = object(
  {
    id,
    radius: positive,
    height: positive,
    step: { ...time, maximum: 2 },
    slope: { ...time, maximum: 89 },
    abilities: list(kinds, 4),
  },
  ['id', 'radius', 'height', 'step', 'slope'],
);
const bounds = all({ min: point, max: point });
const settings = object(
  {
    name: id,
    bounds,
    resolution: { ...positive, minimum: 0.05, maximum: 1 },
    profiles: list(profile, 4, 1),
    ground: flag,
    surfaces: flag,
    colliders: list(all({ physics: id, walkable: flag }), 128),
    areas: list(all({ id, bounds }), 14),
    links: list(all({ id, kind: kinds, from: point, to: point, radius: positive, bidirectional: flag }), 64),
    obstacles: list(all({ physics: id }), 16),
  },
  ['name', 'bounds', 'resolution', 'profiles'],
);
const map = all({
  settings,
  generation: count,
  hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  bytes: { ...count, maximum: 33554432 },
  tiles: count,
  rebuilt: count,
  bakeMs: time,
});
const byId = all({ id });
const row = all({ id, definition: map });
const seed = { ...count, maximum: 4294967295 };
const selection = {
  mapId: id,
  profile: id,
  snap: positive,
  exclude: list(id, 15),
  costs: list(all({ area: id, cost: { ...positive, minimum: 1 } }), 15),
};
const query = fields => object({ ...selection, ...fields }, ['mapId', 'profile', ...Object.keys(fields)]);
const position = object({ found: flag, position: point, reason: id }, ['found']);
export const mapOperations = {
  bake: op(
    'bake',
    'Build a saved tiled surface from authored geometry. Supply id to replace.',
    object({ id, settings }, ['settings']),
    row,
  ),
  rebuild: op('rebuild', 'Refresh changed tiles of a saved map.', byId, row),
  get: op('getMap', 'Read saved settings and build metrics.', byId, row),
  list: op('listMaps', 'List saved surfaces in creation order.', object(), list(row, 8)),
  delete: op('deleteMap', 'Delete an unused surface.', byId, byId),
  find: op(
    'findPath',
    'Plan a complete static route. Link indexes identify takeoff points.',
    object({ ...selection, start: point, destination: point, smooth: flag }, [
      'mapId',
      'profile',
      'start',
      'destination',
    ]),
    object(
      {
        found: flag,
        reason: id,
        points: list(point, 512),
        links: list(all({ index: count, id, exit: point }), 512),
        length: time,
      },
      ['found'],
    ),
  ),
  nearest: op(
    'nearestPoint',
    'Project a point onto a saved surface within snap metres.',
    query({ position: point }),
    position,
  ),
  ray: op(
    'raycast',
    'Test a straight XZ segment on the saved surface.',
    query({ start: point, destination: point }),
    object(
      {
        found: flag,
        reason: id,
        blocked: flag,
        fraction: time,
        distance: time,
        normal: point,
        xz: list({ type: 'number' }, 2, 2),
      },
      ['found'],
    ),
  ),
  wall: op(
    'distanceToWall',
    'Find the closest connected boundary within radius.',
    query({ start: point, radius: positive }),
    object({ found: flag, reason: id, distance: time, normal: point, position: point }, ['found']),
  ),
  move: op(
    'moveAlongSurface',
    'Constrain a local displacement to the saved surface.',
    query({ start: point, destination: point }),
    object({ found: flag, reason: id, reached: flag, position: point }, ['found']),
  ),
  random: op(
    'randomReachable',
    'Sample a reachable point within radius using a seed.',
    query({ start: point, radius: positive, seed }),
    position,
  ),
};
export const mapSchema = map;
export const gaitSchema = object({ idle: id, walk: id, metersPerCycle: positive,
  blendDuration: { ...time, maximum: 10 } }, ['idle', 'walk', 'metersPerCycle']);
export const agentSchema = object(
  {
    ...selection,
    target: id,
    speed: positive,
    acceleration: positive,
    turnSpeed: positive,
    separation: { ...time, maximum: 100 },
    arrival: { ...time, maximum: 1000 },
    followDistance: { ...time, maximum: 1000 },
    forward: { enum: ['negativeZ', 'positiveZ'] },
    locomotion: gaitSchema,
    destination: { oneOf: [point, anchor] },
    pursue: flag,
    autoStart: flag,
    offset: { ...time, maximum: 1000 },
    interval: { ...positive, minimum: 0.1 },
  },
  ['target', 'mapId', 'profile', 'speed', 'destination'],
);
const event = { enum: ['arrived', 'unreachable', 'blocked'] };
export const navSource = all({ type: { enum: ['navigation'] }, navigation: id, event });
export const navMatch = all({ event, position: point, request: count });
export const navActions = ['stop', 'start', 'reset', 'pursue', 'wander'].map(name =>
  all({
    type: { enum: ['navigation.' + name] },
    target: id,
    ...{ pursue: { anchor }, wander: { radius: positive, seed } }[name],
  }),
);
export const navLive = {
  inspectAgent: op(
    'inspect',
    'Inspect live agent state and current plan.',
    byId,
    object(
      {
        id,
        source: { enum: ['runtime'] },
        status: id,
        request: count,
        foot: point,
        reason: { type: 'string' },
        destination: point,
        points: list(point, 512),
        resetReason: id,
        locomotion: all({ speed: time, phase: { type: 'number', minimum: 0, maximum: 1 },
          walkWeight: { type: 'number', minimum: 0, maximum: 1 } }),
      },
      ['id', 'source', 'status', 'request', 'foot'],
    ),
  ),
  navStats: op(
    'stats',
    'Read viewer navigation timings and resident surface counts.',
    object(),
    all({
      source: { enum: ['runtime'] },
      agents: count,
      surfaces: count,
      pending: count,
      bytes: count,
      frameMs: time,
      queryMs: time,
      crowdMs: time,
      obstacleMs: time,
      updates: count,
      errors: list({ type: 'string' }, 32),
    }),
  ),
  navDebug: op(
    'debug',
    'Toggle a viewer wireframe for a loaded surface.',
    object({ enabled: flag, mapId: id, profile: id }, ['enabled']),
    all({ enabled: flag, triangles: count }),
  ),
};
