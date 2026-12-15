import { Color, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';

import { compilePath, createPathEvaluator, easings, samplePathMotion } from './path-animation.js';

import { OperationError } from './operations.js';

const origin = [0, 0, 0];

export function playbackAt(track, now, result = {}) {
  const { duration: limit, loop, playback } = track;
  const duration = limit ?? Infinity;
  const elapsed = playback.status === 'playing' ? Math.max(0, now - playback.anchor) * playback.speed / 1000 : 0;
  let phase = playback.phase + elapsed;
  const path = track.path && loop === 'ping-pong' ? compilePath(track) : null;
  const reverseSpan = path ? path.reverseStart - path.reverseEnd : duration;
  if (loop === 'repeat' && (phase > duration || (elapsed > 0 && phase === duration))) phase %= duration;
  else if (loop === 'ping-pong' && (!path || phase > duration)) {
    phase %= duration + reverseSpan;
  } else if (loop === 'once') phase = Math.min(phase, duration);
  const reverse = loop === 'ping-pong' && (phase > duration || (phase === duration && !path));
  result.phase = phase;
  result.time = reverse ? (path?.reverseStart ?? duration) - (phase - duration) : phase;
  result.direction = reverse ? -1 : 1;
  result.status = playback.status === 'playing' && loop === 'once' && phase >= duration
    ? 'completed' : playback.status;
  return result;
}

export function completedBetween(track, previousTime, now) {
  if (!track || track.loop !== 'once' || track.duration == null) return false;
  const { status, phase, anchor, speed } = track.playback;
  if (status !== 'playing' || phase >= track.duration) return false;
  const end = anchor + (track.duration - phase) * 1000 / speed;
  return previousTime < end && end <= now;
}

export function entityMatrix(entity, evaluator, tracks, now, parentWorld) {
  evaluator.evaluate(entity, tracks, now, parentWorld);
  return new Matrix4().compose(evaluator.geometryPosition(entity.pivot), evaluator.rotation, evaluator.scale);
}

export function sampleClipChannel(track, playback, routeSamples, result) {
  result.time = playback.time;
  result.stopWeight = 0;
  result.routed = Boolean(track.drive);
  if (!track.drive) return result;
  let sample = routeSamples.get(track.drive);
  if (!sample) {
    sample = {};
    routeSamples.set(track.drive, sample);
  }
  if (sample.time !== playback.time || sample.playDirection !== playback.direction) {
    samplePathMotion(track.drive, playback, sample);
    sample.time = playback.time;
    sample.playDirection = playback.direction;
  }
  const { segment, index, elapsed, distance, stationary } = sample;
  const { from, to, mode, cycles = 1, metersPerCycle, stop } = track.phases[index];
  const span = segment.to - segment.from;
  const traveled = distance - segment.from;
  const fraction = mode === 'distance' ? traveled / span : elapsed / segment.duration;
  const count = metersPerCycle === undefined ? cycles : span / metersPerCycle;
  let phase = fraction * count;
  const fullCycles = Math.floor(count);
  if (stop?.mode === 'finish' && count > fullCycles && phase > fullCycles) {
    phase = fullCycles + (phase - fullCycles) / (count - fullCycles);
  }
  const progress = fraction >= 1 && Number.isInteger(phase) ? 1 : phase % 1;
  result.time = from + (to - from) * progress;
  result.phase = phase;
  result.segment = index;
  result.distance = distance;
  result.stationary = stationary;
  if (stop?.mode === 'blend') {
    result.stopWeight = easings['ease-in-out'](Math.max(0, Math.min(1, 1 - (span - traveled) / stop.distance)));
    result.stopTime = stop.pose;
  }
  return result;
}

export function createTransformEvaluator({ materialColor = false, trackWeight } = {}) {
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3();
  const vector = new Vector3();
  const other = new Vector3();
  const targetVector = new Vector3();
  const turn = new Quaternion();
  const endpoint = new Quaternion();
  const targetRotation = new Quaternion();
  const baseRotation = new Quaternion();
  const playback = {};
  const channel = {};
  const routeSamples = new WeakMap();
  const inverse = new Matrix4();
  const parentLinear = new Matrix3();
  const colors = new WeakMap();
  const color = materialColor ? new Color() : null;
  const sampledColor = materialColor ? new Color() : null;
  const targetColor = materialColor ? new Color() : null;

  function readColor(source, value) {
    if (!colors.has(source)) colors.set(source, new Color(value));
    return colors.get(source);
  }

  function sample(track, time) {
    const frames = track.keyframes;
    let low = 0;
    let high = frames.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (frames[middle].time <= time) low = middle;
      else high = middle;
    }
    const start = frames[low];
    const end = frames[high];
    const fraction = time >= end.time ? 1
      : easings[start.easing ?? track.easing]((time - start.time) / (end.time - start.time));
    if (track.property === 'color') {
      sampledColor.lerpColors(readColor(start, start.value), readColor(end, end.value), fraction);
    } else if (track.property === 'rotation') {
      if (track.axis) {
        const angle = start.value + (end.value - start.value) * fraction;
        turn.setFromAxisAngle(vector.fromArray(track.axis), angle);
      } else turn.fromArray(start.value).slerp(endpoint.fromArray(end.value), fraction);
    } else if (typeof start.value === 'number') {
      vector.setScalar(start.value + (end.value - start.value) * fraction);
    } else vector.fromArray(start.value).lerp(other.fromArray(end.value), fraction);
  }

  const evaluatePath = createPathEvaluator();
  return {
    position, rotation, scale, color,
    evaluate(object, tracks, now, parentWorld) {
      position.fromArray(object.position);
      rotation.fromArray(object.rotation);
      if (typeof object.scale === 'number') scale.setScalar(object.scale);
      else scale.fromArray(object.scale);
      if (color && object.material) color.copy(readColor(object.material, object.material.color));
      for (const track of tracks) {
        if (track.property === 'color' && !color) continue;
        const weight = trackWeight?.(track, now) ?? track.layer?.weight ?? 1;
        if (!weight) continue;
        playbackAt(track, now, playback);
        if (track.path) {
          evaluatePath(track, playback, position, rotation, parentWorld);
          continue;
        }
        if (track.translation) {
          vector.fromArray(track.translation.direction).multiplyScalar(playback.time * track.translation.speed);
          if (parentWorld) vector.applyMatrix3(parentLinear.setFromMatrix4(inverse.copy(parentWorld).invert()));
          position.add(vector);
          continue;
        }
        const { time, stopWeight, stopTime } = sampleClipChannel(track, playback, routeSamples, channel);
        sample(track, time);
        if (stopWeight) {
          if (track.property === 'color') targetColor.copy(sampledColor);
          else if (track.property === 'rotation') targetRotation.copy(turn);
          else targetVector.copy(vector);
          sample(track, stopTime);
          if (track.property === 'color') sampledColor.lerpColors(targetColor, sampledColor, stopWeight);
          else if (track.property === 'rotation') turn.copy(targetRotation.slerp(turn, stopWeight));
          else vector.lerpVectors(targetVector, vector, stopWeight);
        }
        if (track.property === 'color') color.lerp(sampledColor, weight);
        else if (track.property === 'rotation') {
          baseRotation.fromArray(object.rotation);
          if (track.space === 'world' || track.space === 'parent') baseRotation.premultiply(turn);
          else baseRotation.multiply(turn);
          rotation.slerp(baseRotation, weight);
        } else if (track.property === 'position') {
          position.lerp(vector.add(other.fromArray(object.position)), weight);
        } else {
          if (typeof object.scale === 'number') vector.multiplyScalar(object.scale);
          else vector.multiply(other.fromArray(object.scale));
          scale.lerp(vector, weight);
        }
      }
    },
    geometryPosition(pivot = origin) {
      return vector.fromArray(pivot).multiply(scale).applyQuaternion(rotation).negate().add(position);
    },
  };
}

export function synchronizedTracks(selected, tracks) {
  const syncIds = new Set(selected.map(track => track.syncId).filter(Boolean));
  if (!syncIds.size) return selected;
  const ids = new Set(selected.map(track => track.id));
  return [...tracks.values()].filter(track => ids.has(track.id) || syncIds.has(track.syncId));
}

export function animationLayerSelection(action, tracks) {
  function channels(id) {
    const track = tracks.get(id);
    if (!track?.syncId || track.pathId) {
      throw new OperationError('ANIMATION_NOT_FOUND', 'Select a member track of a transform clip.');
    }
    return synchronizedTracks([track], tracks).filter(row => row.keyframes);
  }
  const all = channels(action.target);
  const mask = action.targets && new Set(action.targets);
  const selected = mask ? all.filter(row => mask.has(row.targetId)) : all;
  if (!selected.length || (mask && (mask.size !== action.targets.length ||
      [...mask].some(id => !selected.some(row => row.targetId === id))))) {
    throw new OperationError('INVALID_PARAMETERS', 'The mask must name distinct entities with channels in the target clip.');
  }
  if (action.type !== 'animation.crossfade') return { selected };
  const source = channels(action.from);
  const pairs = selected.map(to => ({
    to, from: source.find(row => row.targetId === to.targetId && row.property === to.property),
  }));
  if (pairs.some(({ to, from }) => !from || to.id === from.id || (to.layer?.order ?? 0) === (from.layer?.order ?? 0))) {
    throw new OperationError('INVALID_PARAMETERS', 'Crossfade requires matching source and destination channels on different layers.');
  }
  return { selected, pairs };
}

export function controlPlayback(track, operation, now, time) {
  const { phase, status } = playbackAt(track, now);
  const anchor = (nextPhase, nextStatus) => ({
    ...track, playback: { phase: nextPhase, status: nextStatus, anchor: now, speed: track.speed },
  });
  switch (operation) {
    case 'pause': return anchor(phase, status === 'completed' ? status : 'paused');
    case 'play': return anchor(status === 'completed' ? 0 : phase, 'playing');
    case 'resume': return status === 'paused' ? anchor(phase, 'playing') : track;
    case 'seek': return anchor(time, status === 'playing' ? status : 'paused');
  }
}
