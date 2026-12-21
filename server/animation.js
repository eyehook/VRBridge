import { modelSummary } from './models.js';
import { animationId } from './animation-assets.js';
import { randomUUID } from 'node:crypto';
import { Matrix3, Quaternion, Vector3 } from 'three';
import { animationEasing as easing, animationTime as time, pathMotion as motion, relativePosition, rgb, tuple,
  worldPath as path, worldPosition as vector } from '../client/api-schema.js';
import { compilePath, pathLength, samplePath } from '../client/path-animation.js';
import { controlPlayback, playbackAt } from '../client/animation.js';
import { indexPlayers, selectPlayers, initialPlayback } from '../client/animation-player.js';
import { invalid, object, OperationError } from '../client/operations.js';

export const maxAnimationTracks = 4096;
const id = { type: 'string', maxLength: 64 };
const reference = { type: 'string', minLength: 1, maxLength: 120 };
const name = { type: 'string', maxLength: 120 };
const property = { enum: ['position', 'rotation', 'scale', 'color'] };
const space = { enum: ['world', 'local', 'parent'] };
const loop = { enum: ['once', 'repeat', 'ping-pong'] };
const speed = { type: 'number', minimum: 0.01, maximum: 100 };
const quaternion = tuple(4, { type: 'number', minimum: -1, maximum: 1 });
const angle = { type: 'number', minimum: -1e6, maximum: 1e6 };
const destination = { oneOf: [vector, relativePosition(vector)] };
const keyframes = (items, maxItems = 256) => ({ type: 'array', minItems: 2, maxItems, items });
export const maxClipTimes = 2048;
const frame = object({ time, value: { oneOf: [vector, quaternion, angle, rgb] }, easing }, ['time', 'value']);
const inputFrame = { oneOf: [frame, object({ time, destination, easing }, ['time', 'destination'])] };
const startup = { enum: ['paused','playing'] };
const options = { name, easing, loop, speed, startup };
const pathSpace = { enum: ['world', 'parent'] };
const roll = object({ interpolation: { enum: ['linear', 'smooth'] },
  points: keyframes(object({ distance: { type: 'number', minimum: 0 }, degrees: angle }, ['distance', 'degrees'])),
}, ['points']);
const orientation = object({ mode: { enum: ['independent', 'tangent', 'upright'] }, forward: vector, up: vector, roll }, ['mode']);
const distance = { type: 'number', minimum: 0 };
const common = { id, targetId: id, ...options, duration: time };
const required = ['id', 'targetId', 'property', 'easing', 'loop', 'speed', 'duration'];
const drive = object({ path, motion, easing }, ['path', 'motion', 'easing']);
const positive = { type: 'number', exclusiveMinimum: 0, maximum: 1e6 };
const stop = { oneOf: [
  object({ mode: { enum: ['finish'] } }, ['mode']),
  object({ mode: { enum: ['blend'] }, distance: positive, pose: time }, ['mode', 'distance', 'pose']),
] };
const phase = object({ metersPerCycle: positive, stop, mode: { enum: ['time', 'distance'] }, from: time, to: time,
  cycles: { type: 'integer', minimum: 1, maximum: 1024 } }, ['mode', 'from', 'to']);
const phases = { type: 'array', minItems: 1, maxItems: 512, items: phase };
const weight = { type: 'number', minimum: 0, maximum: 1 };
const blend = { enum: ['normal', 'additive'] };
const modelOptions = { property: { enum: ['model'] }, modelClip: reference, weight,
  mask: { type: 'array', items: reference, minItems: 1, maxItems: 128 },
  blend };
const modelTrack = { ...common, ...modelOptions, playerId: id, assetId: id, drive, phases, clipDuration: time, clipIndex: { type: 'integer', minimum: 0, maximum: 31 } };
const modelRequired = [...required, 'modelClip', 'clipIndex'];
export function validateModelTrack(track, summary) {
  const clip = summary.clips.find(row => row.name === track.modelClip);
  const duration = track.clipDuration ?? track.duration;
  if (!clip || (track.clipIndex !== undefined && summary.clips[track.clipIndex] !== clip) ||
      (duration !== undefined && duration !== clip.duration)) {
    reject('Unknown model clip or incorrect duration. Check model.get for available clips.');
  }
  if (track.mask && (new Set(track.mask).size !== track.mask.length || track.mask.some(name => !clip.nodes.includes(name)))) {
    reject('Mask must list distinct animated nodes in this model clip.');
  }
  return clip.duration;
}
const keyframeTrack = { ...common, property, axis: vector, space, keyframes: keyframes(frame, maxClipTimes), playerId: id,
  drive, phases, weight, blend, assetId: id };

const pathTrack = { ...common, property: { enum: ['position'] }, space: pathSpace, path, motion, orientation, length: distance,
  pathId: id, playerId: id, distanceOffset: angle, clip: { enum: [true] }, assetId: id };
const translation = object({ direction: vector, speed: { type: 'number', minimum: 0.001, maximum: 1000 } },
  ['direction', 'speed']);
const translationOptions = { translation, duration: { oneOf: [{ ...time, exclusiveMinimum: 0 }, { type: 'null' }] } };
const translationTrack = { ...common, ...translationOptions, property: pathTrack.property, loop: { enum: ['once'] } };
const translationRequired = [...required, 'translation'];
const pathName = { ...name, minLength: 1 };
const pathAsset = object({ id, name: pathName, path, length: distance }, ['id', 'name', 'path', 'length']);
const pathInput = object({ name: pathName, path }, ['name', 'path']);
const follower = object({ targetId: reference, name, orientation, distanceOffset: angle }, ['targetId']);
const keyframeRequired = [...required, 'keyframes'];
const pathRequired = [...required, 'space', 'path', 'motion', 'length'];
const transformSchema = object({
  position: tuple(3), rotation: tuple(4), scale: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, tuple(3)] },
}, ['position', 'rotation', 'scale']);
const worldPose = object({ position: tuple(3), matrix: tuple(16) }, ['position', 'matrix']);
const savedTrack = { oneOf: [object(modelTrack, modelRequired), object(keyframeTrack, keyframeRequired), object(pathTrack, pathRequired),
  object(translationTrack, translationRequired)] };
const playbackSchema = object({
  status: { enum: ['playing', 'paused', 'completed'] }, time: { type: 'number', minimum: 0 }, direction: { enum: [-1, 1] },
}, ['status', 'time', 'direction']);
const info = { oneOf: [
  object({ ...modelTrack, playback: playbackSchema }, [...modelRequired, 'playback']),
  object({ ...keyframeTrack, playback: playbackSchema }, [...keyframeRequired, 'playback']),
  object({ ...pathTrack, playback: playbackSchema }, [...pathRequired, 'playback']),
  object({ ...translationTrack, playback: playbackSchema }, [...translationRequired, 'playback']),
] };
const list = { type: 'array', items: info };
const selector = { oneOf: [object({ id }, ['id']), object({ targetId: reference }, ['targetId']),
  object({ all: { enum: [true] } }, ['all'])] };
const control = (operation, description, parameters = selector) =>
  ({ name: `animation.${operation}`, description, parameters, response: list });
const clipChannel = { oneOf: [
  object({ targetId: reference, ...modelOptions, phases }, ['targetId', 'property', 'modelClip']),
  object({ targetId: reference, property, axis: vector, space, name, blend, times: keyframes(time, maxClipTimes),
  values: keyframes(frame.properties.value, maxClipTimes), easing, phases }, ['targetId', 'property', 'values']),
] };
const clipRoute = object({ targetId: reference, path, motion, orientation }, ['targetId', 'path', 'motion']);
export const clipParameters = object({ ...options, weight, times: keyframes(time, maxClipTimes),
  channels: { type: 'array', minItems: 1, maxItems: 256, items: clipChannel }, route: clipRoute }, ['times', 'channels']);
const bindingKey = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' };
const assetName = { ...name, minLength: 1 };
const assetInput = object({ name: assetName, clip: clipParameters }, ['name', 'clip']);
const clipAsset = object({ id, ...assetInput.properties }, ['id', ...assetInput.required]);
const assetSummary = object({ id, name: assetName, keys: { type: 'array', items: bindingKey },
  routed: { type: 'boolean' } }, ['id', 'name', 'keys', 'routed']);
const routeOverride = object({ path, motion, orientation }, ['path', 'motion']);
const compound = object({ id, tracks: list }, ['id', 'tracks']);
const details = { oneOf: [...info.oneOf, compound] };
const summary = object({ id, name, duration: { oneOf: [time, { type: 'null' }] }, startup, loop, speed,
  playback: playbackSchema, route: id, assetId: id, tracks: { type: 'array', items: id } },
  ['id','duration','startup','loop','speed','playback','tracks']);
const definitions = {
  assetCreate: { name: 'clip.create', description: 'Save reusable clip data with symbolic target keys.',
    parameters: assetInput, response: clipAsset },
  assetGet: { name: 'clip.get', description: 'Read a reusable clip asset.', parameters: object({ id }, ['id']), response: clipAsset },
  assetList: { name: 'clip.list', description: 'List clip assets and the target keys they require.', parameters: object(),
    response: { type: 'array', items: assetSummary } },
  assetDelete: { name: 'clip.delete', description: 'Delete a clip asset without removing previously bound clips.',
    parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
  assetBind: { name: 'clip.bind', description: 'Bind a reusable clip to named targets in an existing group.',
    parameters: object({ id, group: reference, name, startup, weight, route: routeOverride,
      bindings: { type: 'array', minItems: 1, maxItems: 128,
        items: object({ key: bindingKey, targetId: reference }, ['key', 'targetId']) } }, ['id', 'group', 'bindings']),
    response: compound },
  create: { name: 'animation.create',
    description: 'Create a player from synchronized channels, path followers or one track. Bind a named modelClip on a model group or create a transform track. Set startup to playing or paused. Position takes relative keyframes, a path with a motion profile, or a world translation with optional duration. Rotation uses relative quaternions or signed radians. Scale is one factor for groups and three factors for other targets. Color takes absolute #RRGGBB values for targets with a mesh material.',
    parameters: { oneOf: [
      clipParameters,
      object({ startup, easing, speed, loop, pathId: id, motion,
        followers: { type: 'array', minItems: 1, maxItems: 256, items: follower },
      }, ['pathId','motion','followers']),
      object({ name, loop, speed, startup, targetId: reference, ...modelOptions }, ['targetId','property','modelClip']),
      object({ ...options, targetId: reference, property, blend, weight, axis: vector, space, keyframes: keyframes(inputFrame) },
        ['targetId', 'property', 'keyframes']),
      object({ ...options, targetId: reference, property: pathTrack.property, space: pathSpace, path, motion, orientation },
        ['targetId', 'property', 'path', 'motion']),
      object({ ...options, targetId: reference, property: pathTrack.property, pathId: id, motion, orientation },
        ['targetId', 'property', 'pathId', 'motion']),
      object({ name, speed, startup, targetId: reference, property: pathTrack.property, ...translationOptions },
        ['targetId', 'property', 'translation']),
    ] }, response: details },
  update: { name: 'animation.update', description: 'Edit playback options or replace keyframes, path geometry, motion, orientation, or translation and duration.',
    parameters: object({ id, ...options, axis: vector, space, keyframes: keyframes(inputFrame), path, motion, orientation, ...translationOptions }, ['id']), response: details },
  get: { name: 'animation.get', description: 'Inspect a player or one channel by ID.',
    parameters: object({ id }, ['id']), response: details },
  list: { name: 'animation.list', description: 'List players and their channel IDs, optionally filtered by target.',
    parameters: object({ targetId: reference }), response: { type: 'array', items: summary } },
  delete: { name: 'animation.delete', description: 'Delete the entire player by player or channel ID.',
    parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
  play: control('play', 'Start playback or restart a completed track. Select by id, targetId, or all:true.'),
  resume: control('resume', 'Continue paused tracks from their playheads.'),
  stop: control('stop', 'Pause at time zero.'),
  pause: control('pause', 'Freeze tracks at their current playheads.'),
  seek: control('seek', 'Move playheads to a time in seconds, preserving playing or paused state.',
    { oneOf: selector.oneOf.map(schema => object({ ...schema.properties, time }, [...schema.required, 'time'])) }),
  pathCreate: { name: 'path.create', description: 'Save a named world-space path.', parameters: pathInput, response: pathAsset },
  pathGet: { name: 'path.get', description: 'Read a saved path by ID.',
    parameters: object({ id }, ['id']), response: pathAsset },
  pathList: { name: 'path.list', description: 'List saved paths.', parameters: object({}),
    response: { type: 'array', items: pathAsset } },
  pathDelete: { name: 'path.delete', description: 'Delete an unused saved path.',
    parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
  pathSample: { name: 'path.sample', description: 'Sample positions, tangents and optional orientation quaternions along a saved world path.',
    parameters: object({ id, orientation, distances: { type: 'array', minItems: 1, maxItems: 512, items: { type: 'number' } } }, ['id', 'distances']),
    response: object({ length: distance, samples: { type: 'array', items:
      object({ distance, position: tuple(3), tangent: tuple(3), rotation: tuple(4) }, ['distance', 'position', 'tangent']) } }, ['length', 'samples']) },
  transform: { name: 'scene.getTransform', description: 'Read authored and server-evaluated transforms by ID or group label. Use scene.inspectTransform for viewer-local effects.',
    parameters: object({ id: reference }, ['id']), response: object({
      id, pivot: vector, authored: transformSchema, evaluated: { oneOf: [transformSchema, { type: 'null' }] },
      tracking: object({ reference, status: { enum: ['current', 'lastKnown', 'unavailable'] },
        sampledAt: { oneOf: [{ type: 'number' }, { type: 'null' }] } }, ['reference', 'status', 'sampledAt']),
      world: { oneOf: [object({ authored: worldPose, evaluated: worldPose }, ['authored', 'evaluated']), { type: 'null' }] },
    }, ['id', 'pivot', 'authored', 'evaluated', 'world']) },
};
export const animationOperations = Object.values(definitions);

function reject(message) {
  throw new OperationError('INVALID_PARAMETERS', message);
}

function validateFrames(track, target) {
  const { property, axis, keyframes: frames } = track;
  if (axis && (property !== 'rotation' || Math.abs(Math.hypot(...axis) - 1) > 0.001)) reject('Axis must be a unit rotation axis.');
  if (frames[0].time !== 0 || (!track.drive && frames.at(-1).time !== track.duration) ||
      frames.some((frame, index) => index && frame.time <= frames[index - 1].time)) {
    reject('Keyframe times must start at zero and strictly increase.');
  }
  if (property === 'color') {
    if (!target.material || track.space) reject('Color tracks require a mesh material and have no coordinate space.');
    if (frames.some(frame => invalid(frame.value, rgb))) reject('Color keyframes require #RRGGBB values.');
    return;
  }
  for (const { value } of frames) {
    if (property === 'rotation' && axis) {
      if (typeof value !== 'number') reject('Axis rotation requires signed radians.');
    } else if (property === 'scale' && target.type === 'group') {
      if (typeof value !== 'number' || value <= 0 || value > 1000) {
        reject('Group scale keyframes require a single positive factor at most 1000.');
      }
    } else if (!Array.isArray(value) || value.length !== (property === 'rotation' ? 4 : 3)) {
      reject('Keyframe value does not match the property.');
    } else if (property === 'rotation' && Math.abs(Math.hypot(...value) - 1) > 0.001) {
      reject('Rotation keyframes must be unit quaternions.');
    } else if (property === 'scale' && value.some(component => component <= 0 || component > 1000)) {
      reject('Scale factors must be positive and at most 1000.');
    }
  }
}

function validatePhases(track) {
  if (Boolean(track.drive) !== Boolean(track.phases)) reject('Route phases require a route and a phase for each motion segment.');
  if (!track.drive) return;
  let profile;
  try { profile = compilePath(track.drive); } catch (error) { reject(error.message); }
  const { duration, segments } = profile;
  const end = track.clipDuration ?? track.keyframes.at(-1).time;
  if (track.loop === 'ping-pong' || duration !== track.duration || segments.length !== track.phases.length ||
      track.phases.some(({ mode, from, to, cycles, metersPerCycle, stop }, index) => {
        const span = segments[index].to - segments[index].from;
        return from > end || to > end || (mode === 'distance' && !span) ||
          (metersPerCycle !== undefined && (mode !== 'distance' || cycles !== undefined || span / metersPerCycle > 1e6)) ||
          (stop !== undefined && metersPerCycle === undefined) ||
          (stop?.mode === 'blend' && (stop.distance > span || stop.pose > end));
      })) {
    reject('Supply one valid phase per route motion segment, using time for dwells and values within the clip time grid.');
  }
}

function normalizeTranslation(track) {
  const { direction, speed } = track.translation;
  const largest = Math.max(...direction.map(Math.abs));
  if (!largest) reject('Supply a nonzero translation direction.');
  const scaled = direction.map(value => value / largest);
  const length = Math.hypot(...scaled);
  return { ...track, translation: { direction: scaled.map(value => value / length), speed } };
}

function withPathMetrics(track) {
  try {
    const { length, duration } = compilePath(track);
    return { ...track, length, duration };
  } catch (error) {
    reject(error.message);
  }
}

function propertiesOf(track) {
  return track.path && track.orientation && track.orientation.mode !== 'independent'
    ? ['position', 'rotation'] : [track.property];
}

function checkConflicts(track, others) {
  if (track.modelClip) return;
  const properties = propertiesOf(track);
  if (others.some(other => {
    if (other.id === track.id || !propertiesOf(other).some(value => properties.includes(value))) return false;
    if (!track.keyframes || !other.keyframes) return true;
    if (track.playerId && track.playerId === other.playerId) return true;
    return !(track.playerId && other.playerId) && track.weight === undefined && other.weight === undefined;
  })) {
    reject('The target already has a track controlling one of these properties.');
  }
}

function createPathAsset(id, { name, path }) {
  try {
    return { id, name, path, length: pathLength(path) };
  } catch (error) {
    reject(error.message);
  }
}

export function restorePaths(saved) {
  if (!Array.isArray(saved) || saved.length > 256) reject('Invalid saved paths.');
  const paths = new Map();
  const names = new Set();
  for (const asset of saved) {
    if (invalid(asset, object({ id, name: pathName, path }, ['id', 'name', 'path'])) ||
        paths.has(asset.id) || names.has(asset.name)) reject('Invalid saved path.');
    paths.set(asset.id, createPathAsset(asset.id, asset));
    names.add(asset.name);
  }
  return paths;
}

export function restoreAnimations(saved, objects, paths = new Map()) {
  if (!Array.isArray(saved) || saved.length > maxAnimationTracks) reject('Invalid saved animations.');
  const targets = new Map(objects.map(object => [object.id, object]));
  const tracks = new Map();
  const byTarget = new Map();
  const synchronized = new Map();
  const drives = new Map();
  const now = performance.now();
  for (const savedDefinition of saved) {
    if (!savedDefinition || typeof savedDefinition !== 'object') reject('Invalid saved animation.');
    let definition = savedDefinition;
    if (definition.pathId !== undefined) {
      const asset = paths.get(definition.pathId);
      if (!asset || definition.path !== undefined || definition.space !== 'world') reject('Invalid saved path reference.');
      definition = { ...definition, path: asset.path };
    }
    if (definition.path && invalid({ ...definition, length: 0, duration: 0 }, savedTrack)) reject('Invalid saved animation.');
    const group = synchronized.get(definition.playerId);
    const follower = definition.pathId !== undefined && definition.playerId !== undefined;
    if (follower && definition.distanceOffset === undefined) reject('Invalid saved follower.');
    if (!follower && definition.distanceOffset !== undefined) reject('Invalid saved distance offset.');
    if ((definition.clip || definition.drive || definition.phases) && definition.playerId === undefined) {
      reject('Invalid saved clip channel.');
    }
    if (definition.path && definition.playerId && !follower && !definition.clip) reject('Invalid saved clip route.');
    if (group && (group.startup !== definition.startup || Boolean(group.pathId) !== follower || group.loop !== definition.loop || group.speed !== definition.speed ||
        (follower && (group.pathId !== definition.pathId || group.easing !== definition.easing ||
          JSON.stringify(group.motion) !== JSON.stringify(definition.motion))))) {
      reject('Saved synchronized tracks must share playback settings.');
    }
    if (group && follower) definition = { ...definition, motion: group.motion };
    if (definition.drive) {
      const previous = drives.get(definition.playerId);
      if (previous && JSON.stringify(previous) !== JSON.stringify(definition.drive)) {
        reject('Saved clip channels must share the same route profile.');
      }
      if (previous) definition = { ...definition, drive: previous };
      else drives.set(definition.playerId, definition.drive);
    }

    let track = definition.path ? withPathMetrics(definition) : definition;
    if (invalid(track, savedTrack) || !targets.has(track.targetId) || tracks.has(track.id) ||
        (group && track.duration !== group.duration)) reject('Invalid saved animation.');
    if (track.modelClip) {
      if (Boolean(track.drive) !== (track.clipDuration !== undefined)) reject('Invalid model phase duration.');
      validatePhases(track);
      if (!targets.get(track.targetId).modelId || track.duration <= 0) reject('Missing model or invalid clip duration.');
    } else if (track.translation) track = normalizeTranslation(track);
    else if (!track.path) {
      validateFrames(track, targets.get(track.targetId));
      validatePhases(track);
    }
    if (track.assetId && !track.playerId) reject('Clip metadata requires a synchronized clip.');
    const others = byTarget.get(track.targetId) ?? [];
    checkConflicts(track, others);
    const restored = { ...track, startup: track.startup ?? 'paused', playback: group?.playback ?? initialPlayback(track, now) };
    if (track.playerId) synchronized.set(track.playerId, restored);
    others.push(restored);
    byTarget.set(track.targetId, others);
    tracks.set(track.id, restored);
  }
  for (const track of tracks.values()) {
    const drive = track.clip && drives.get(track.playerId);
    if (drive && JSON.stringify(drive) !== JSON.stringify({ path: track.path, motion: track.motion, easing: track.easing })) {
      reject('Saved clip channels do not match the route.');
    }
  }
  return tracks;
}

export const savePaths = paths => [...paths.values()].map(({ length, ...asset }) => asset);

export const saveAnimations = tracks => [...tracks.values()].map(({ playback, length, duration, path, ...track }) => {
  if (!path) return { ...track, duration };
  return track.pathId ? track : { ...track, path };
});

export function convertParentPath(track, previousParent, nextParent) {
  if (!track.path || track.space !== 'parent') return track;
  const matrix = nextParent.clone().invert().multiply(previousParent);
  const factor = new Vector3().setFromMatrixColumn(matrix, 0).length();
  const point = new Vector3();
  const path = { ...track.path, points: track.path.points.map(value => point.fromArray(value).applyMatrix4(matrix).toArray()) };
  const motion = { ...track.motion };
  if (motion.mode === 'constant-speed') motion.speed *= factor;
  if (motion.mode === 'spatial-speed') {
    motion.points = motion.points.map(({ distance, speed, ...rest }) => ({
      ...rest, distance: motion.units === 'normalized' ? distance : distance * factor, speed: speed * factor,
    }));
  }
  if (motion.mode === 'distance-time' && motion.units !== 'normalized') {
    motion.keyframes = motion.keyframes.map(frame => ({ ...frame, distance: frame.distance * factor }));
  }
  let { orientation } = track;
  if (orientation?.mode === 'tangent') {
    orientation = { ...orientation, up: point.fromArray(orientation.up ?? [0, 1, 0]).transformDirection(matrix).toArray() };
    if (orientation.roll) orientation.roll = { ...orientation.roll,
      points: orientation.roll.points.map(p => ({ ...p, distance: p.distance * factor })) };
  }
  const { playback, ...definition } = track;
  const next = withPathMetrics({ ...definition, path, motion, ...(orientation ? { orientation } : {}) });
  if (invalid(next, savedTrack)) reject('The converted path exceeds supported limits.');
  return { ...next, playback };
}
const anchor = (track, phase, status, now) => ({ ...track, playback: { phase, status, anchor: now, speed: track.speed } });
function inspect({ playback, ...track }, now) {
  const { time, direction, status } = playbackAt({ ...track, playback }, now);
  return { ...track, playback: { time, direction, status } };
}

async function compile(track, object, resolve, parentFrame, signal) {
  if (track.property === 'color' && track.space) reject('Color tracks have no coordinate space.');
  if (track.property === 'scale' && track.space) reject('Scale factors are always object-local.');
  if (track.axis && (track.property !== 'rotation' || !Math.hypot(...track.axis))) reject('Supply a nonzero rotation axis.');
  const needsFrame = track.space === 'world' || track.keyframes.some(frame => frame.destination);
  const frameOfParent = needsFrame ? await parentFrame(object, signal) : null;
  const relativeWorld = frameOfParent && track.space === 'world';
  const parentLinear = relativeWorld ? new Matrix3().setFromMatrix4(frameOfParent.inverse) : null;
  const inverseOrientation = relativeWorld ? frameOfParent.rotation.clone().invert() : null;
  const local = track.property === 'position' && track.space === 'local';
  const frames = [];
  for (const { destination, time, value, easing } of track.keyframes) {
    let resolved = value;
    if (destination) {
      if (track.property !== 'position') reject('Destinations are only for position tracks.');
      const world = Array.isArray(destination) ? destination : await resolve(destination, signal);
      const point = frameOfParent ? new Vector3().fromArray(world).applyMatrix4(frameOfParent.inverse).toArray() : world;
      resolved = point.map((component, index) => component - object.position[index]);
    } else if (local && Array.isArray(value) && value.length === 3) {
      resolved = new Vector3().fromArray(value).applyQuaternion(new Quaternion().fromArray(object.rotation)).toArray();
    } else if (parentLinear && track.property === 'position' && Array.isArray(value) && value.length === 3) {
      resolved = new Vector3().fromArray(value).applyMatrix3(parentLinear).toArray();
    } else if (inverseOrientation && track.property === 'rotation' && !track.axis && Array.isArray(value) && value.length === 4) {
      resolved = new Quaternion().fromArray(value).premultiply(inverseOrientation).multiply(frameOfParent.rotation).toArray();
    }
    if (track.property === 'color' && typeof resolved === 'string') resolved = resolved.toLowerCase();
    frames.push({ time, value: resolved, ...(easing ? { easing } : {}) });
  }
  const result = { ...track, keyframes: frames, duration: frames.at(-1).time };
  if (relativeWorld || (track.property === 'position' && object.parent)) result.space = 'parent';
  else if (local) result.space = 'world';
  if (result.axis) {
    const axis = new Vector3().fromArray(result.axis).normalize();
    if (inverseOrientation) axis.applyQuaternion(inverseOrientation);
    result.axis = axis.toArray();
  }
  const issue = invalid(result, savedTrack);
  if (issue) reject(issue);
  validateFrames(result, object);
  if (result.property === 'rotation' && !result.axis) {
    for (const frame of frames) frame.value = new Quaternion().fromArray(frame.value).normalize().toArray();
  }
  return result;
}

const assetKeys = clip => [...new Set([...clip.channels, ...(clip.route ? [clip.route] : [])].map(row => row.targetId))];

async function checkAsset(asset) {
  const { clip } = asset;
  const keys = assetKeys(clip);
  if (!asset.name.trim() || keys.some(key => invalid(key, bindingKey))) reject('Use symbolic clip target keys and a nonblank name.');
  if (clip.route && clip.loop === 'ping-pong') reject('Route clips support once and repeat playback.');
  if (clip.times[0] !== 0 || clip.times.some((t, i) => i && t <= clip.times[i-1])) {
    reject('Clip times must start at zero and strictly increase.');
  }
  const duration = clip.times.at(-1);
  const profile = clip.route && { ...clip.route, easing: clip.easing ?? 'linear' };
  const routeDuration = profile && withPathMetrics(profile).duration;
  const properties = new Set();
  for (const { targetId, property, axis, space, values, phases, times = clip.times } of clip.channels) {
    const slot = targetId + ':' + property;
    if (properties.has(slot) || (targetId === clip.route?.targetId &&
        (property === 'position' || (property === 'rotation' && !['independent', undefined].includes(clip.route.orientation?.mode))))) {
      reject('A clip asset cannot drive a target property twice.');
    }
    properties.add(slot);
    if (property === 'model') {
      if (phases && !profile) reject('Model phases require a route.');
      if (phases) validatePhases({ drive: profile, phases, clipDuration: 86400,
        duration: routeDuration, loop: clip.loop });
      continue;
    }
    if (times.at(-1) !== duration || values.length !== times.length || (phases && !profile) || (!phases && profile && duration !== routeDuration)) {
      reject('Clip asset channels need one value per time and valid route phase timing.');
    }
    const keyframes = times.map((time, index) => ({ time, value: values[index] }));
    await compile({ id: 'asset-check', targetId, property, ...(axis ? { axis } : {}), ...(space ? { space } : {}),
      easing: clip.easing ?? 'linear', loop: clip.loop ?? 'repeat', speed: clip.speed ?? 1, keyframes },
    { type: property === 'scale' && typeof values[0] === 'number' ? 'group' : 'box',
      position: [0, 0, 0], rotation: [0, 0, 0, 1], material: {} }, undefined, () => null);
    if (phases) validatePhases({ drive: profile, phases, keyframes, duration: routeDuration, loop: clip.loop });
  }
}

export function restoreClipAssets(saved) {
  if (invalid(saved, { type: 'array', maxItems: 128, items: clipAsset })) reject('Invalid saved clip assets.');
  const assets = new Map(saved.map(asset => [asset.id, asset]));
  if (assets.size !== saved.length || new Set(saved.map(asset => asset.name)).size !== saved.length) reject('Duplicate saved clip asset.');
  return assets;
}

export function registerAnimationOperations({ registry, mutate, getTracks, getPaths, commitPaths, commit, publishPlayback, lookup, resolve, parentFrame, transform, getAssets, commitAssets }) {
  function findPath(id) {
    const asset = getPaths().get(id);
    if (!asset) throw new OperationError('PATH_NOT_FOUND', 'No saved path has that ID. Use path.list to find IDs.');
    return asset;
  }
  registry.registerDefinition(definitions.pathGet, ({ id }) => findPath(id));
  registry.registerDefinition(definitions.pathList, () => [...getPaths().values()]);
  registry.registerDefinition(definitions.pathSample, ({ id, distances, orientation }) => {
    const { path, length } = findPath(id);
    try {
      return { length, samples: samplePath(path, distances, orientation) };
    } catch (error) {
      reject(error.message);
    }
  });
  mutate(definitions.pathCreate, async (params, signal) => {
    const paths = getPaths();
    if (paths.size >= 256) reject('Too many saved paths.');
    if (!params.name.trim() || [...paths.values()].some(asset => asset.name === params.name)) {
      reject('Supply a unique, nonblank path name.');
    }
    const asset = createPathAsset(randomUUID(), params);
    await commitPaths(new Map(paths).set(asset.id, asset), signal);
    return asset;
  });
  mutate(definitions.pathDelete, async ({ id }, signal) => {
    findPath(id);
    if ([...getTracks().values()].some(track => track.pathId === id)) reject('The path is still used by an animation.');
    const paths = new Map(getPaths());
    paths.delete(id);
    await commitPaths(paths, signal);
    return { id, deleted: true };
  });

  function select({ id, targetId }) {
    const tracks = getTracks();
    const selected = selectPlayers(indexPlayers(tracks.values()), tracks,
      { id, targetId: targetId === undefined ? undefined : lookup(targetId).id });
    if (id !== undefined && !selected.length) {
      throw new OperationError('ANIMATION_NOT_FOUND', 'Unknown player or channel. Use animation.list to find IDs.');
    }
    return selected;
  }
  function describePlayer(player, now) {
    const tracks = player.channels.map(channel => inspect(channel, now));
    return tracks[0].id === player.id ? tracks[0] : { id: player.id, tracks };
  }
  registry.registerDefinition(definitions.get, ({ id }) => {
    const track = getTracks().get(id);
    return track ? inspect(track, performance.now()) : describePlayer(select({ id })[0], performance.now());
  });
  registry.registerDefinition(definitions.list, filter => {
    const now = performance.now();
    return select(filter).map(({ id, duration, startup, loop, speed, channels }) => {
      const [first] = channels;
      const route = channels.find(track => track.clip);
      return { id, duration, startup, loop, speed, playback: inspect(first, now).playback,
        ...(first.name !== undefined && { name: first.name }), ...(route && { route: route.id }),
        ...(first.assetId && { assetId: first.assetId }), tracks: channels.map(track => track.id) };
    });
  });
  mutate(definitions.transform, ({ id }, signal) => transform(lookup(id), signal));

  async function authorPath(track, target, orient, signal) {
    if (orient && track.space === 'parent' && track.orientation?.mode === 'tangent' && !track.orientation.up) {
      const parent = await parentFrame(target, signal);
      if (parent) {
        const up = new Vector3(0, 1, 0).applyQuaternion(parent.rotation.clone().invert()).toArray();
        track = { ...track, orientation: { ...track.orientation, up } };
      }
    }
    const result = withPathMetrics(track);
    const issue = invalid(result, savedTrack);
    if (issue) reject(issue);
    return result;
  }

  async function write(track, signal) {
    await commit(new Map(getTracks()).set(track.id, track), signal, [track]);
    return inspect(track, performance.now());
  }
  // All authoring inputs compile into the same player and commit once.
  async function install(channels, signal) {
    const tracks = new Map(getTracks());
    const targets = Map.groupBy(tracks.values(), track => track.targetId);
    const sequences = new Map();
    for (const { keyframes } of tracks.values()) if (keyframes) sequences.set(animationId(keyframes), keyframes);
    const now = performance.now();
    const playback = initialPlayback(channels[0], now);
    for (const track of channels) {
      track.startup ??= 'paused';
      track.playback = playback;
      if (track.keyframes) {
        const key = animationId(track.keyframes);
        track.keyframes = sequences.get(key) ?? track.keyframes;
        sequences.set(key, track.keyframes);
      }
      const others = targets.get(track.targetId) ?? [];
      checkConflicts(track, others);
      others.push(track);
      targets.set(track.targetId, others);
      tracks.set(track.id, track);
    }
    await commit(tracks, signal, channels);
    return describePlayer(indexPlayers(channels).values().next().value, now);
  }

  async function bindModel(channel, target, signal) {
    if (!target.modelId) reject('Select a group with a modelId.');
    const summary = await modelSummary(target.modelId, signal);
    return { duration: validateModelTrack(channel, summary),
      clipIndex: summary.clips.findIndex(clip => clip.name === channel.modelClip) };
  }
  mutate(definitions.create, async (params, signal) => {
    if (params.channels) return createClip(params, signal);
    if (params.followers) return createFollowers(params, signal);
    const target = lookup(params.targetId);
    const definition = { id: randomUUID(), easing: 'linear', loop: 'once', speed: 1, startup: 'paused', ...params, targetId: target.id };
    if (definition.pathId !== undefined) definition.path = findPath(definition.pathId).path;
    const track = definition.modelClip ? { ...definition, ...await bindModel(definition, target, signal) }
      : definition.path ? await authorPath({ space: 'world', ...definition }, target, true, signal)
      : definition.translation ? normalizeTranslation({ duration: null, ...definition })
      : await compile(definition, target, resolve, parentFrame, signal);
    return install([track], signal);
  });

  async function updatePlayer({ id, channels: selected }, changes, signal) {
    if (!changes.motion) {
      if (Object.keys(changes).some(key => !['speed', 'startup'].includes(key))) {
        reject('Edit shared speed or startup, or supply a replacement route motion.');
      }
      const now = performance.now();
      const state = playbackAt(selected[0], now);
      const { playback } = anchor({ ...selected[0], ...changes }, state.phase, state.status, now);
      const tracks = new Map(getTracks());
      const upsert = selected.map(track => ({ ...track, ...changes, playback }));
      for (const track of upsert) tracks.set(track.id, track);
      await commit(tracks, signal, upsert);
      return describePlayer({ id, channels: upsert }, now);
    }
    if (Object.keys(changes).some(key => !['motion', 'path', 'orientation'].includes(key))) {
      reject('Update route geometry and motion separately from playback options.');
    }
    const route = selected.find(track => track.clip);
    if (!route) throw new OperationError('ANIMATION_NOT_FOUND', 'No routed clip has that ID.');
    const { playback: previousPlayback, ...definition } = route;
    const replaced = await authorPath({ ...definition, ...changes }, lookup(route.targetId), false, signal);
    const drive = { path: replaced.path, motion: replaced.motion, easing: replaced.easing };
    const now = performance.now();
    const status = playbackAt(route, now).status === 'playing' ? 'playing' : 'paused';
    const updatedRoute = anchor(replaced, 0, status, now);
    const tracks = new Map(getTracks());
    const upsert = selected.map(track => {
      if (track.id === route.id) return updatedRoute;
      if (!track.drive && track.duration !== replaced.duration) {
        reject('Map every channel to route phases before changing the route duration.');
      }
      const updated = { ...track, duration: replaced.duration, playback: updatedRoute.playback,
        ...(track.drive ? { drive } : {}) };
      validatePhases(updated);
      return updated;
    });
    for (const track of upsert) {
      checkConflicts(track, [...tracks.values()].filter(other => other.targetId === track.targetId));
      tracks.set(track.id, track);
    }
    await commit(tracks, signal, upsert);
    return describePlayer({ id, channels: upsert }, now);
  }
  async function createClip({ times, channels, route, name, weight, startup, easing = 'linear', loop = 'repeat', speed = 1 }, signal, assetId) {
    if (times[0] !== 0 || times.some((time, index) => index && time <= times[index - 1])) {
      reject('Clip times must start at zero and strictly increase.');
    }
    if (route && loop === 'ping-pong') reject('Route clips support once and repeat playback.');
    const playerId = randomUUID();
    const shared = { playerId, ...(startup ? { startup } : {}), ...(weight !== undefined ? { weight } : {}), ...(name !== undefined ? { name } : {}), easing, loop, speed };
    const upsert = [];
    let routeTrack;
    if (route) {
      const target = lookup(route.targetId);
      routeTrack = await authorPath({ playerId, easing, loop, speed, ...(startup ? { startup } : {}), ...(name !== undefined ? { name } : {}), ...route, id: randomUUID(), targetId: target.id,
        clip: true, ...(assetId ? { assetId } : {}), property: 'position', space: 'world' }, target, true, signal);
      upsert.push(routeTrack);
    }
    const duration = routeTrack?.duration ?? times.at(-1);
    const routeDrive = route && { path: route.path, motion: route.motion, easing };
    for (const { targetId, values, phases, times: grid = times, ...channel } of channels) {
      if (channel.modelClip) {
        const target = lookup(targetId);
        if (upsert.some(row => row.modelClip && row.targetId === target.id)) reject('Duplicate model channel.');
        if (phases && !route) reject('Model phases require a route.');
        const { duration: clipDuration, clipIndex } = await bindModel(channel, target, signal);
        if (!phases && clipDuration !== duration) reject('Match the model duration or map its phases.');
        const track = { ...shared, ...channel, id: randomUUID(), targetId: target.id, duration,
          clipIndex,
          ...(assetId ? { assetId } : {}), ...(phases ? { drive: routeDrive, phases, clipDuration } : {}) };
        validatePhases(track);
        upsert.push(track);
        continue;
      }
      if (grid.at(-1) !== times.at(-1) || values.length !== grid.length) reject('Each channel must supply one value per clip time.');
      if (phases && !route) reject('Distance and time phases require a route.');
      if (!phases && times.at(-1) !== duration) reject('Unmapped channels must end at the route duration.');
      const target = lookup(targetId);
      const frames = grid.map((time, index) => ({ time, value: values[index] }));
      const compiled = await compile({ ...shared, ...channel, targetId: target.id, id: randomUUID(), keyframes: frames },
        target, resolve, parentFrame, signal);
      const track = { ...compiled, ...(assetId ? { assetId } : {}),
        ...(phases ? { duration, drive: routeDrive, phases } : {}) };
      validatePhases(track);
      upsert.push(track);
    }
    return install(upsert, signal);
  }

  function findAsset(id) {
    const asset = getAssets().get(id);
    if (!asset) throw new OperationError('ANIMATION_NOT_FOUND', 'No reusable clip has that ID. Use clip.list.');
    return asset;
  }
  registry.registerDefinition(definitions.assetGet, ({ id }) => findAsset(id));
  registry.registerDefinition(definitions.assetList, () => [...getAssets().values()].map(({ id, name, clip }) =>
    ({ id, name, keys: assetKeys(clip), routed: Boolean(clip.route) })));
  mutate(definitions.assetCreate, async (params, signal) => {
    if (getAssets().size >= 128 || [...getAssets().values()].some(asset => asset.name === params.name)) {
      reject('Use a unique clip name. A scene can save up to 128 reusable clips.');
    }
    await checkAsset(params);
    const asset = { ...params, id: randomUUID() };
    await commitAssets(new Map(getAssets()).set(asset.id, asset), signal);
    return asset;
  });
  mutate(definitions.assetDelete, async ({ id }, signal) => {
    findAsset(id);
    const assets = new Map(getAssets());
    assets.delete(id);
    await commitAssets(assets, signal);
    return { id, deleted: true };
  });
  mutate(definitions.assetBind, ({ id, group, bindings, route, ...options }, signal) => {
    const { clip, name } = findAsset(id);
    const root = lookup(group);
    if (root.type !== 'group') reject('Bind the reusable clip to a group.');
    const targets = new Map();
    for (const { key, targetId } of bindings) {
      const target = lookup(targetId);
      let entry = target;
      while (entry.id !== root.id && entry.parent?.kind === 'group') entry = lookup(entry.parent.id);
      if (entry.id !== root.id || targets.has(key)) reject('Bindings must map distinct keys to targets within the group.');
      targets.set(key, target.id);
    }
    const keys = assetKeys(clip);
    if (keys.length !== targets.size || keys.some(key => !targets.has(key))) reject('Provide exactly the symbolic keys returned by clip.list.');
    if (route && !clip.route) reject('Only routed clips accept a route override.');
    const bind = ({ targetId, ...channel }) => ({ ...channel, targetId: targets.get(targetId) });
    return createClip({ ...clip, name, ...options, channels: clip.channels.map(bind),
      ...(clip.route ? { route: bind({ ...clip.route, ...route }) } : {}) }, signal, id);
  });

  async function createFollowers({ pathId, motion, followers, startup, easing = 'linear', speed = 1, loop = 'once' }, signal) {
    const { path } = findPath(pathId);
    const playerId = randomUUID();
    const shared = { pathId, playerId, ...(startup ? { startup } : {}), path, motion, easing, speed, loop, space: 'world', property: 'position' };
    const upsert = [];
    for (const { targetId, distanceOffset = 0, ...options } of followers) {
      const target = lookup(targetId);
      const track = withPathMetrics({ ...shared, ...options, id: randomUUID(), targetId: target.id, distanceOffset });
      upsert.push(track);
    }
    return install(upsert, signal);
  }

  mutate(definitions.update, async ({ id, ...changes }, signal) => {
    const player = select({ id })[0];
    if (player.channels[0].playerId) return updatePlayer(player, changes, signal);
    const { playback, ...previous } = player.channels[0];
    if (previous.pathId && (changes.path || changes.space === 'parent')) reject('Saved paths use their original world geometry.');
    let track;
    if (previous.modelClip) {
      track = { ...previous, ...changes };
      if (invalid(track, object(modelTrack, modelRequired)) || changes.easing) reject('Edit model animation name, loop or speed.');
    } else if (previous.translation) {
      const next = { ...previous, ...changes };
      const issue = invalid(next, object(translationTrack, translationRequired));
      if (issue || changes.easing !== undefined) reject('Translation tracks support editing name, speed, translation, and duration.');
      track = changes.translation ? normalizeTranslation(next) : next;
    } else if (changes.translation !== undefined || changes.duration !== undefined) {
      reject('Create a translation track to use translation settings.');
    } else if (previous.path) {
      if (changes.axis || changes.keyframes || (changes.space && changes.space !== previous.space && !changes.path)) {
        reject('Supply replacement path points to change path space. Use motion for distance-time keyframes.');
      }
      track = await authorPath({ ...previous, ...changes }, lookup(previous.targetId), Boolean(changes.orientation), signal);
    } else {
      if (changes.path || changes.motion || changes.orientation) reject('Create a path track to use path animation settings.');
      if ((changes.space || changes.axis) && !changes.keyframes) reject('Supply replacement keyframes to change their coordinate space or axis.');
      if (previous.axis && changes.space && changes.space !== previous.space && !changes.axis) {
        reject('Supply the rotation axis in the new coordinate space.');
      }
      const next = { ...previous, ...changes };
      track = changes.keyframes ? await compile(next, lookup(next.targetId), resolve, parentFrame, signal) : next;
    }
    checkConflicts(track, [...getTracks().values()].filter(row => row.targetId === track.targetId));
    const now = performance.now();
    const state = playbackAt({ ...previous, playback }, now);
    let unchangedTiming = track.duration === previous.duration && track.loop === previous.loop;
    if (unchangedTiming && track.path && track.loop === 'ping-pong') {
      const before = compilePath(previous);
      const after = compilePath(track);
      unchangedTiming = before.reverseStart === after.reverseStart && before.reverseEnd === after.reverseEnd;
    }
    const phase = unchangedTiming ? state.phase : Math.min(state.time, track.duration ?? Infinity);
    const status = state.status === 'completed' && (!unchangedTiming || phase < track.duration)
      ? 'paused' : state.status;
    return write(anchor(track, phase, status, now), signal);
  });

  mutate(definitions.delete, async ({ id }, signal) => {
    const deleted = select({ id })[0].channels.map(row => row.id);
    const tracks = new Map(getTracks());
    for (const key of deleted) tracks.delete(key);
    await commit(tracks, signal, [], deleted);
    return { id, deleted: true };
  });

  for (const operation of ['play', 'resume', 'pause', 'stop', 'seek']) {
    mutate(definitions[operation], (params) => {
      const now = performance.now();
      const updated = [];
      for (const { channels } of select(params)) {
        if (operation === 'seek' && params.time > (channels[0].duration ?? Infinity)) {
          reject('Seek time exceeds a selected player duration.');
        }
        const { playback } = controlPlayback(channels[0], operation, now, params.time);
        for (const track of channels) updated.push({ ...track, playback });
      }
      if (updated.length) {
        const tracks = new Map(getTracks());
        for (const track of updated) tracks.set(track.id, track);
        publishPlayback(tracks, updated);
      }
      const sampledAt = performance.now();
      return updated.map(track => inspect(track, sampledAt));
    });
  }
}
