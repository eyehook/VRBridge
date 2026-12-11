import { randomUUID } from 'node:crypto';
import { Matrix3, Quaternion, Vector3 } from 'three';
import { tuple } from '../client/api-schema.js';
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
const destination = { oneOf: [vector, object({
  relativeTo: { enum: ['headset', 'leftController', 'rightController', 'markedPosition'] }, offset: vector,
}, ['relativeTo', 'offset'])] };
const keyframes = items => ({ type: 'array', minItems: 2, maxItems: 256, items });
const frame = object({ time, value: { oneOf: [vector, quaternion, angle] }, easing }, ['time', 'value']);
const inputFrame = { oneOf: [frame, object({ time, destination, easing }, ['time', 'destination'])] };
const options = { name, easing, loop, speed };
const definition = { id, targetId: id, property, name, axis: vector, space, easing, loop, speed,
  keyframes: keyframes(frame), duration: time };
const required = ['id', 'targetId', 'property', 'easing', 'loop', 'speed', 'keyframes', 'duration'];
const transformSchema = object({
  position: tuple(3), rotation: tuple(4), scale: tuple(3),
}, ['position', 'rotation', 'scale']);
const worldPose = object({ position: tuple(3), matrix: tuple(16) }, ['position', 'matrix']);
const savedTrack = object(definition, required);
const info = object({ ...definition, playback: object({
  status: { enum: ['playing', 'paused', 'completed'] }, time, direction: { enum: [-1, 1] },
}, ['status', 'time', 'direction']) }, [...required, 'playback']);
const list = { type: 'array', items: info };
const selector = { oneOf: [object({ id }, ['id']), object({ targetId: reference }, ['targetId']),
  object({ all: { enum: [true] } }, ['all'])] };
const control = (operation, description, parameters = selector) =>
  ({ name: `animation.${operation}`, description, parameters, response: list });
const definitions = {
  create: { name: 'animation.create',
    description: 'Create a paused relative transform track. Position values are offsets. Position destinations resolve to offsets once. Rotation uses relative quaternions or signed radians with an axis. Scale values are factors.',
    parameters: object({ ...options, targetId: reference, property, axis: vector, space, keyframes: keyframes(inputFrame) },
      ['targetId', 'property', 'keyframes']), response: info },
  update: { name: 'animation.update', description: 'Edit a track name, easing, speed, loop mode, or replace its keyframes.',
    parameters: object({ id, ...options, axis: vector, space, keyframes: keyframes(inputFrame) }, ['id']), response: info },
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
      id, pivot: vector, authored: transformSchema, evaluated: transformSchema,
      world: object({ authored: worldPose, evaluated: worldPose }, ['authored', 'evaluated']),
    }, ['id', 'pivot', 'authored', 'evaluated', 'world']) },
};
export const animationOperations = Object.values(definitions);

function reject(message) {
  throw new OperationError('INVALID_PARAMETERS', message);
}

function validateFrames(track) {
  const { property, axis, keyframes: frames } = track;
  if (axis && (property !== 'rotation' || Math.abs(Math.hypot(...axis) - 1) > 0.001)) reject('Axis must be a unit rotation axis.');
  if (frames[0].time !== 0 || frames.at(-1).time !== track.duration ||
      frames.some((frame, index) => index && frame.time <= frames[index - 1].time)) {
    reject('Keyframe times must start at zero and strictly increase.');
  }
  for (const { value } of frames) {
    if (property === 'rotation' && axis) {
      if (typeof value !== 'number') reject('Axis rotation requires signed radians.');
    } else if (!Array.isArray(value) || value.length !== (property === 'rotation' ? 4 : 3)) {
      reject('Keyframe value does not match the property.');
    } else if (property === 'rotation' && Math.abs(Math.hypot(...value) - 1) > 0.001) {
      reject('Rotation keyframes must be unit quaternions.');
    } else if (property === 'scale' && value.some(component => component <= 0 || component > 1000)) {
      reject('Scale factors must be positive and at most 1000.');
    }
  }
}

export function restoreAnimations(saved, objects) {
  if (!Array.isArray(saved) || saved.length > 3 * objects.length) reject('Invalid saved animations.');
  const ids = new Set(objects.map(object => object.id));
  const tracks = new Map();
  const properties = new Set();
  for (const track of saved) {
    if (invalid(track, savedTrack) || !ids.has(track.targetId) || tracks.has(track.id) ||
        properties.has(`${track.targetId}:${track.property}`)) reject('Invalid saved animation.');
    validateFrames(track);
    properties.add(`${track.targetId}:${track.property}`);
    tracks.set(track.id, anchor(track, 0, 'paused', 0));
  }
  return tracks;
}

export const saveAnimations = tracks => [...tracks.values()].map(({ playback, ...track }) => track);
const anchor = (track, phase, status, now) => ({ ...track, playback: { phase, status, anchor: now, speed: track.speed } });
function inspect({ playback, ...track }, now) {
  const { time, direction, status } = playbackAt({ ...track, playback }, now);
  return { ...track, playback: { time, direction, status } };
}

async function compile(track, object, resolve, parentFrame, signal) {
  if (track.property === 'scale' && track.space) reject('Scale factors are always object-local.');
  if (track.axis && (track.property !== 'rotation' || !Math.hypot(...track.axis))) reject('Supply a nonzero rotation axis.');
  const frameOfParent = parentFrame(object, performance.now());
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
  if (relativeWorld || (track.property === 'position' && object.parentId)) result.space = 'parent';
  else if (local) result.space = 'world';
  if (result.axis) {
    const axis = new Vector3().fromArray(result.axis).normalize();
    if (inverseOrientation) axis.applyQuaternion(inverseOrientation);
    result.axis = axis.toArray();
  }
  const issue = invalid(result, savedTrack);
  if (issue) reject(issue);
  validateFrames(result);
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
  registry.registerDefinition(definitions.transform, ({ id }) => transform(lookup(id), performance.now()));

  async function write(track, signal) {
    await commit(new Map(getTracks()).set(track.id, track), signal, [track]);
    return inspect(track, performance.now());
  }
  mutate(definitions.create, async (params, signal) => {
    const target = lookup(params.targetId);
    if (select(params).some(track => track.property === params.property)) reject('The target already has a track for this property.');
    const track = await compile({
      id: randomUUID(), easing: 'linear', loop: 'once', speed: 1, ...params, targetId: target.id,
    }, target, resolve, parentFrame, signal);
    return write(anchor(track, 0, 'paused', 0), signal);
  });

  mutate(definitions.update, async ({ id, ...changes }, signal) => {
    const { playback, ...previous } = find(id);
    if ((changes.space || changes.axis) && !changes.keyframes) reject('Supply replacement keyframes to change their coordinate space or axis.');
    if (previous.axis && changes.space && changes.space !== previous.space && !changes.axis) {
      reject('Supply the rotation axis in the new coordinate space.');
    }
    const next = { ...previous, ...changes };
    const track = changes.keyframes ? await compile(next, lookup(next.targetId), resolve, parentFrame, signal) : next;
    const now = performance.now();
    const state = playbackAt({ ...previous, playback }, now);
    const unchangedTiming = track.duration === previous.duration && track.loop === previous.loop;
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
