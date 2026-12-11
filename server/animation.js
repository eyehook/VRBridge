import { randomUUID } from 'node:crypto';
import { Matrix3, Quaternion, Vector3 } from 'three';
import { relativePosition, tuple } from '../client/api-schema.js';
import { compilePath } from '../client/path-animation.js';
import { playbackAt } from '../client/animation.js';
import { invalid, object, OperationError } from '../client/operations.js';

const id = { type: 'string', maxLength: 64 };
const reference = { type: 'string', minLength: 1, maxLength: 120 };
const name = { type: 'string', maxLength: 120 };
const property = { enum: ['position', 'rotation', 'scale'] };
const space = { enum: ['world', 'local', 'parent'] };
const easing = { enum: ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'step'] };
const loop = { enum: ['once', 'repeat', 'ping-pong'] };
const time = { type: 'number', minimum: 0, maximum: 86400 };
const speed = { type: 'number', minimum: 0.01, maximum: 100 };
const vector = tuple(3, { type: 'number', minimum: -1e6, maximum: 1e6 });
const quaternion = tuple(4, { type: 'number', minimum: -1, maximum: 1 });
const angle = { type: 'number', minimum: -1e6, maximum: 1e6 };
const destination = { oneOf: [vector, relativePosition(vector)] };
const keyframes = items => ({ type: 'array', minItems: 2, maxItems: 256, items });
const frame = object({ time, value: { oneOf: [vector, quaternion, angle] }, easing }, ['time', 'value']);
const inputFrame = { oneOf: [frame, object({ time, destination, easing }, ['time', 'destination'])] };
const options = { name, easing, loop, speed };
const path = object({
  points: { type: 'array', items: vector, minItems: 2, maxItems: 128 },
  interpolation: { enum: ['linear', 'catmull-rom'] },
  closed: { type: 'boolean' },
}, ['points', 'interpolation', 'closed']);
const pathSpace = { enum: ['world', 'parent'] };
const orientation = object({ mode: { enum: ['independent', 'tangent', 'upright'] }, forward: vector, up: vector }, ['mode']);
const distance = { type: 'number', minimum: 0 };
const units = { enum: ['meters', 'normalized'] };
const travelSpeed = { type: 'number', exclusiveMinimum: 0 };
const motion = { oneOf: [
  object({ mode: { enum: ['constant-speed'] }, speed: travelSpeed }, ['mode', 'speed']),
  object({ mode: { enum: ['spatial-speed'] }, units,
    points: keyframes(object({ distance, speed: distance, dwell: time }, ['distance', 'speed'])),
  }, ['mode', 'points']),
  object({ mode: { enum: ['distance-time'] }, units,
    keyframes: keyframes(object({ time, distance, easing }, ['time', 'distance'])),
  }, ['mode', 'keyframes']),
] };
const common = { id, targetId: id, ...options, duration: time };
const required = ['id', 'targetId', 'property', 'easing', 'loop', 'speed', 'duration'];
const transformTrack = { ...common, property, axis: vector, space, keyframes: keyframes(frame) };
const pathTrack = { ...common, property: { enum: ['position'] }, space: pathSpace, path, motion, orientation, length: distance };
const transformRequired = [...required, 'keyframes'];
const pathRequired = [...required, 'space', 'path', 'motion', 'length'];
const transformSchema = object({
  position: tuple(3), rotation: tuple(4), scale: { oneOf: [{ type: 'number', exclusiveMinimum: 0 }, tuple(3)] },
}, ['position', 'rotation', 'scale']);
const worldPose = object({ position: tuple(3), matrix: tuple(16) }, ['position', 'matrix']);
const savedTrack = { oneOf: [object(transformTrack, transformRequired), object(pathTrack, pathRequired)] };
const playbackSchema = object({
  status: { enum: ['playing', 'paused', 'completed'] }, time, direction: { enum: [-1, 1] },
}, ['status', 'time', 'direction']);
const info = { oneOf: [
  object({ ...transformTrack, playback: playbackSchema }, [...transformRequired, 'playback']),
  object({ ...pathTrack, playback: playbackSchema }, [...pathRequired, 'playback']),
] };
const list = { type: 'array', items: info };
const selector = { oneOf: [object({ id }, ['id']), object({ targetId: reference }, ['targetId']),
  object({ all: { enum: [true] } }, ['all'])] };
const control = (operation, description, parameters = selector) =>
  ({ name: `animation.${operation}`, description, parameters, response: list });
const definitions = {
  create: { name: 'animation.create',
    description: 'Create a paused animation track. Position takes relative keyframes or an absolute world or parent path with a motion profile. Rotation uses relative quaternions or signed radians. Scale is one factor for groups and three factors for other targets.',
    parameters: { oneOf: [
      object({ ...options, targetId: reference, property, axis: vector, space, keyframes: keyframes(inputFrame) },
        ['targetId', 'property', 'keyframes']),
      object({ ...options, targetId: reference, property: pathTrack.property, space: pathSpace, path, motion, orientation },
        ['targetId', 'property', 'path', 'motion']),
    ] }, response: info },
  update: { name: 'animation.update', description: 'Edit playback options or replace keyframes, path geometry, motion, or orientation.',
    parameters: object({ id, ...options, axis: vector, space, keyframes: keyframes(inputFrame), path, motion, orientation }, ['id']), response: info },
  get: { name: 'animation.get', description: 'Inspect a definition and its live playback state.',
    parameters: object({ id }, ['id']), response: info },
  list: { name: 'animation.list', description: 'List definitions and live playback states, optionally by target.',
    parameters: object({ targetId: reference }), response: list },
  delete: { name: 'animation.delete', description: 'Remove a track from the scene and saved data.',
    parameters: object({ id }, ['id']), response: object({ id, deleted: { enum: [true] } }, ['id', 'deleted']) },
  play: control('play', 'Start playback or restart a completed track. Select by id, targetId, or all:true.'),
  resume: control('resume', 'Continue paused tracks from their playheads.'),
  pause: control('pause', 'Freeze tracks at their current playheads.'),
  seek: control('seek', 'Move playheads to a time in seconds, preserving playing or paused state.',
    { oneOf: selector.oneOf.map(schema => object({ ...schema.properties, time }, [...schema.required, 'time'])) }),
  transform: { name: 'scene.getTransform', description: 'Read authored and evaluated parent-local transforms and world pivot positions and matrices by ID or group label.',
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

export function restoreAnimations(saved, objects) {
  if (!Array.isArray(saved) || saved.length > 3 * objects.length) reject('Invalid saved animations.');
  const targets = new Map(objects.map(object => [object.id, object]));
  const tracks = new Map();
  const byTarget = new Map();
  for (const savedDefinition of saved) {
    if (!savedDefinition || typeof savedDefinition !== 'object' ||
        (savedDefinition.path && invalid({ ...savedDefinition, length: 0, duration: 0 }, savedTrack))) {
      reject('Invalid saved animation.');
    }
    const track = savedDefinition.path ? withPathMetrics(savedDefinition) : savedDefinition;
    if (invalid(track, savedTrack) || !targets.has(track.targetId) || tracks.has(track.id)) reject('Invalid saved animation.');
    if (!track.path) validateFrames(track, targets.get(track.targetId));
    const others = byTarget.get(track.targetId) ?? [];
    checkConflicts(track, others);
    others.push(track);
    byTarget.set(track.targetId, others);
    tracks.set(track.id, track);
  }
  const now = performance.now();
  for (const [id, track] of tracks) {
    tracks.set(id, track.loop === 'once' ? anchor(track, 0, 'paused', 0) : anchor(track, 0, 'playing', now));
  }
  return tracks;
}

export const saveAnimations = tracks => [...tracks.values()].map(({ playback, length, duration, ...track }) =>
  track.path ? track : { ...track, duration });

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

export function registerAnimationOperations({ registry, mutate, getTracks, commit, publishPlayback, lookup, resolve, parentFrame, transform }) {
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
    const track = definition.path ? await authorPath({ space: 'world', ...definition }, target, true, signal)
      : await compile(definition, target, resolve, parentFrame, signal);
    checkConflicts(track, select(params));
    return write(anchor(track, 0, 'paused', 0), signal);
  });

  mutate(definitions.update, async ({ id, ...changes }, signal) => {
    const { playback, ...previous } = find(id);
    let track;
    if (previous.path) {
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
    const phase = unchangedTiming ? state.phase : Math.min(state.time, track.duration);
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
      const selected = select(params);
      if (operation === 'seek' && selected.some(track => params.time > track.duration)) {
        reject('Seek time exceeds a selected track duration.');
      }
      const updated = selected.map(track => {
        const { phase, status } = playbackAt(track, now);
        switch (operation) {
          case 'pause': return anchor(track, phase, status === 'completed' ? status : 'paused', now);
          case 'play': return anchor(track, status === 'completed' ? 0 : phase, 'playing', now);
          case 'resume': return status === 'paused' ? anchor(track, phase, 'playing', now) : track;
          case 'seek': return anchor(track, params.time, status === 'playing' ? status : 'paused', now);
        }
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
