import { randomUUID } from 'node:crypto';
import { Matrix3, Quaternion, Vector3 } from 'three';
import { animationEasing as easing, animationTime as time, pathMotion as motion, relativePosition, rgb, tuple,
  worldPath as path, worldPosition as vector } from '../client/api-schema.js';
import { compilePath, pathLength, samplePath } from '../client/path-animation.js';
import { controlPlayback, playbackAt, synchronizedTracks } from '../client/animation.js';
import { invalid, object, OperationError } from '../client/operations.js';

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
const keyframes = items => ({ type: 'array', minItems: 2, maxItems: 256, items });
const frame = object({ time, value: { oneOf: [vector, quaternion, angle, rgb] }, easing }, ['time', 'value']);
const inputFrame = { oneOf: [frame, object({ time, destination, easing }, ['time', 'destination'])] };
const options = { name, easing, loop, speed };
const pathSpace = { enum: ['world', 'parent'] };
const roll = object({ interpolation: { enum: ['linear', 'smooth'] },
  points: keyframes(object({ distance: { type: 'number', minimum: 0 }, degrees: angle }, ['distance', 'degrees'])),
}, ['points']);
const orientation = object({ mode: { enum: ['independent', 'tangent', 'upright'] }, forward: vector, up: vector, roll }, ['mode']);
const distance = { type: 'number', minimum: 0 };
const common = { id, targetId: id, ...options, duration: time };
const required = ['id', 'targetId', 'property', 'easing', 'loop', 'speed', 'duration'];
const keyframeTrack = { ...common, property, axis: vector, space, keyframes: keyframes(frame) };
const pathTrack = { ...common, property: { enum: ['position'] }, space: pathSpace, path, motion, orientation, length: distance,
  pathId: id, syncId: id, distanceOffset: angle };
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
const savedTrack = { oneOf: [object(keyframeTrack, keyframeRequired), object(pathTrack, pathRequired),
  object(translationTrack, translationRequired)] };
const playbackSchema = object({
  status: { enum: ['playing', 'paused', 'completed'] }, time: { type: 'number', minimum: 0 }, direction: { enum: [-1, 1] },
}, ['status', 'time', 'direction']);
const info = { oneOf: [
  object({ ...keyframeTrack, playback: playbackSchema }, [...keyframeRequired, 'playback']),
  object({ ...pathTrack, playback: playbackSchema }, [...pathRequired, 'playback']),
  object({ ...translationTrack, playback: playbackSchema }, [...translationRequired, 'playback']),
] };
const list = { type: 'array', items: info };
const selector = { oneOf: [object({ id }, ['id']), object({ targetId: reference }, ['targetId']),
  object({ all: { enum: [true] } }, ['all']), object({ syncId: id }, ['syncId'])] };
const control = (operation, description, parameters = selector) =>
  ({ name: `animation.${operation}`, description, parameters, response: list });
const definitions = {
  create: { name: 'animation.create',
    description: 'Create a paused animation track. Position takes relative keyframes, a path with a motion profile, or a world translation with optional duration. Rotation uses relative quaternions or signed radians. Scale is one factor for groups and three factors for other targets. Color takes absolute #RRGGBB values for targets with a mesh material.',
    parameters: { oneOf: [
      object({ ...options, targetId: reference, property, axis: vector, space, keyframes: keyframes(inputFrame) },
        ['targetId', 'property', 'keyframes']),
      object({ ...options, targetId: reference, property: pathTrack.property, space: pathSpace, path, motion, orientation },
        ['targetId', 'property', 'path', 'motion']),
      object({ ...options, targetId: reference, property: pathTrack.property, pathId: id, motion, orientation },
        ['targetId', 'property', 'pathId', 'motion']),
      object({ name, speed, targetId: reference, property: pathTrack.property, ...translationOptions },
        ['targetId', 'property', 'translation']),
    ] }, response: info },
  update: { name: 'animation.update', description: 'Edit playback options or replace keyframes, path geometry, motion, orientation, or translation and duration.',
    parameters: object({ id, ...options, axis: vector, space, keyframes: keyframes(inputFrame), path, motion, orientation, ...translationOptions }, ['id']), response: info },
  get: { name: 'animation.get', description: 'Inspect a definition and its live playback state.',
    parameters: object({ id }, ['id']), response: info },
  list: { name: 'animation.list', description: 'List definitions and live playback states, optionally by target.',
    parameters: object({ targetId: reference }), response: list },
  delete: { name: 'animation.delete', description: 'Remove a track from the scene and saved data.',
    parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
  play: control('play', 'Start playback or restart a completed track. Select by id, targetId, syncId, or all:true.'),
  resume: control('resume', 'Continue paused tracks from their playheads.'),
  pause: control('pause', 'Freeze tracks at their current playheads.'),
  seek: control('seek', 'Move playheads to a time in seconds, preserving playing or paused state.',
    { oneOf: selector.oneOf.map(schema => object({ ...schema.properties, time }, [...schema.required, 'time'])) }),
  follow: { name: 'animation.follow', description: 'Create a paused set of synchronized followers on a saved world-space path.',
    parameters: object({ easing, speed, loop, pathId: id, motion,
      followers: { type: 'array', minItems: 1, maxItems: 256, items: follower },
    }, ['pathId', 'motion', 'followers']),
    response: object({ syncId: id, tracks: list }, ['syncId', 'tracks']) },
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
  if (frames[0].time !== 0 || frames.at(-1).time !== track.duration ||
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
  const properties = propertiesOf(track);
  if (others.some(other => other.id !== track.id && propertiesOf(other).some(value => properties.includes(value)))) {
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
  if (!Array.isArray(saved) || saved.length > 4 * objects.length) reject('Invalid saved animations.');
  const targets = new Map(objects.map(object => [object.id, object]));
  const tracks = new Map();
  const byTarget = new Map();
  const synchronized = new Map();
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
    const group = synchronized.get(definition.syncId);
    if (definition.syncId !== undefined) {
      if (!definition.pathId || definition.distanceOffset === undefined) reject('Invalid saved follower.');
      if (group) {
        if (group.pathId !== definition.pathId || group.loop !== definition.loop || group.speed !== definition.speed ||
            group.easing !== definition.easing || JSON.stringify(group.motion) !== JSON.stringify(definition.motion)) {
          reject('Saved followers must share a path and playback settings.');
        }
        definition = { ...definition, motion: group.motion };
      }
    } else if (definition.distanceOffset !== undefined) reject('Invalid saved distance offset.');
    let track = definition.path ? withPathMetrics(definition) : definition;
    if (invalid(track, savedTrack) || !targets.has(track.targetId) || tracks.has(track.id)) reject('Invalid saved animation.');
    if (track.translation) track = normalizeTranslation(track);
    else if (!track.path) validateFrames(track, targets.get(track.targetId));
    const others = byTarget.get(track.targetId) ?? [];
    checkConflicts(track, others);
    const restored = group ? { ...track, playback: group.playback }
      : anchor(track, 0, track.loop === 'once' ? 'paused' : 'playing', track.loop === 'once' ? 0 : now);
    if (track.syncId) synchronized.set(track.syncId, restored);
    others.push(restored);
    byTarget.set(track.targetId, others);
    tracks.set(track.id, restored);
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

export function registerAnimationOperations({ registry, mutate, getTracks, getPaths, commitPaths, commit, publishPlayback, lookup, resolve, parentFrame, transform }) {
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

  function find(id) {
    const track = getTracks().get(id);
    if (!track) throw new OperationError('ANIMATION_NOT_FOUND', 'No animation has that ID. Use animation.list to find IDs.');
    return track;
  }
  function select({ id, targetId }) {
    if (id !== undefined) return [find(id)];
    const resolvedId = targetId === undefined ? undefined : lookup(targetId).id;
    return [...getTracks().values()].filter(track => resolvedId === undefined || track.targetId === resolvedId);
  }
  registry.registerDefinition(definitions.get, ({ id }) => inspect(find(id), performance.now()));
  registry.registerDefinition(definitions.list, filter => {
    const now = performance.now();
    return select(filter).map(track => inspect(track, now));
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
  mutate(definitions.create, async (params, signal) => {
    const target = lookup(params.targetId);
    const definition = { id: randomUUID(), easing: 'linear', loop: 'once', speed: 1, ...params, targetId: target.id };
    if (definition.pathId !== undefined) definition.path = findPath(definition.pathId).path;
    const track = definition.path ? await authorPath({ space: 'world', ...definition }, target, true, signal)
      : definition.translation ? normalizeTranslation({ duration: null, ...definition })
        : await compile(definition, target, resolve, parentFrame, signal);
    checkConflicts(track, select(params));
    return write(anchor(track, 0, 'paused', 0), signal);
  });

  mutate(definitions.follow, async ({ pathId, motion, followers, easing = 'linear', speed = 1, loop = 'once' }, signal) => {
    const { path } = findPath(pathId);
    const syncId = randomUUID();
    const shared = { pathId, syncId, path, motion, easing, speed, loop, space: 'world', property: 'position' };
    const tracks = new Map(getTracks());
    const upsert = [];
    for (const { targetId, distanceOffset = 0, ...options } of followers) {
      const target = lookup(targetId);
      const track = withPathMetrics({ ...shared, ...options, id: randomUUID(), targetId: target.id, distanceOffset });
      checkConflicts(track, [...tracks.values()].filter(other => other.targetId === target.id));
      const next = upsert.length ? { ...track, playback: upsert[0].playback } : anchor(track, 0, 'paused', 0);
      tracks.set(next.id, next);
      upsert.push(next);
    }
    await commit(tracks, signal, upsert);
    return { syncId, tracks: upsert.map(track => inspect(track, 0)) };
  });

  mutate(definitions.update, async ({ id, ...changes }, signal) => {
    const { playback, ...previous } = find(id);
    if (previous.syncId) reject('Synchronized follower definitions are fixed. Create a replacement set to change them.');
    if (previous.pathId && (changes.path || changes.space === 'parent')) reject('Saved paths use their original world geometry.');
    let track;
    if (previous.translation) {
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
    checkConflicts(track, select({ targetId: track.targetId }));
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
    find(id);
    const tracks = new Map(getTracks());
    tracks.delete(id);
    await commit(tracks, signal, [], [id]);
    return { id, deleted: true };
  });

  for (const operation of ['play', 'resume', 'pause', 'seek']) {
    mutate(definitions[operation], (params) => {
      const now = performance.now();
      const matches = params.syncId === undefined ? select(params)
        : [...getTracks().values()].filter(track => track.syncId === params.syncId);
      if (params.syncId !== undefined && !matches.length) {
        throw new OperationError('ANIMATION_NOT_FOUND', 'No followers have that synchronization ID.');
      }
      const selected = synchronizedTracks(matches, getTracks());
      if (operation === 'seek' && selected.some(track => params.time > (track.duration ?? Infinity))) {
        reject('Seek time exceeds a selected track duration.');
      }
      const clocks = new Map();
      const updated = selected.map(track => {
        const playback = clocks.get(track.syncId);
        if (playback) return { ...track, playback };
        const next = controlPlayback(track, operation, now, params.time);
        if (track.syncId) clocks.set(track.syncId, next.playback);
        return next;
      });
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
